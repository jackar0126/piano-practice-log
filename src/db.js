/**
 * 练琴记录 V1 - 本地持久化存储层 (IndexedDB)
 *
 * 将读写存储与界面、计时统计严格解耦。
 * 包含 5 个 ObjectStore：
 * - categories: 练习分类（含 4 个内置分类与可扩展分类）
 * - items: 自定义项目（subitem）与常驻曲目（piece），稳定编号，改名/归档保留历史
 * - sessions: 练习场次表（按场次唯一编号幂等覆盖，防止连点重复保存）
 * - details: 练习明细表（按 sessionId 关联，保存或修改场次时原子替换该场次全部明细）
 * - drafts: 进行中草稿（固定 key='current'，开始/暂停/继续/换项/结束时立即落盘，草稿不参与累计统计）
 * - settings: 站点元信息与备份演练记录
 */

import { DEFAULT_CATEGORIES, clonePlain } from './models.js';

const DB_NAME = 'piano_practice_v1_db';
const DB_VERSION = 1;

let dbPromise = null;

/**
 * 打开或初始化 IndexedDB
 * @returns {Promise<IDBDatabase>}
 */
export function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (event) => {
      const db = req.result;

      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('items')) {
        const itemStore = db.createObjectStore('items', { keyPath: 'id' });
        itemStore.createIndex('by_category', 'categoryId', { unique: false });
        itemStore.createIndex('by_type', 'itemType', { unique: false });
      }
      if (!db.objectStoreNames.contains('sessions')) {
        const sessionStore = db.createObjectStore('sessions', { keyPath: 'id' });
        sessionStore.createIndex('by_date', 'localDate', { unique: false });
      }
      if (!db.objectStoreNames.contains('details')) {
        const detailStore = db.createObjectStore('details', { keyPath: 'id' });
        detailStore.createIndex('by_session', 'sessionId', { unique: false });
        detailStore.createIndex('by_piece', 'pieceId', { unique: false });
      }
      if (!db.objectStoreNames.contains('drafts')) {
        db.createObjectStore('drafts', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('无法打开本地 IndexedDB 数据库'));
    };
  });

  return dbPromise;
}

function promisifyRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function waitTransaction(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务中止'));
  });
}

/**
 * 确保四个默认分类已写入数据库
 */
export async function ensureDefaultCategories() {
  const db = await openDatabase();
  const tx = db.transaction(['categories'], 'readwrite');
  const store = tx.objectStore('categories');
  const existing = await promisifyRequest(store.getAll());
  const existingIds = new Set(existing.map((c) => c.id));

  for (const cat of DEFAULT_CATEGORIES) {
    if (!existingIds.has(cat.id)) {
      store.put(clonePlain(cat));
    }
  }
  await waitTransaction(tx);
}

/**
 * 读取全部持久化业务数据（启动时一次性加载到内存状态并校验）
 */
export async function loadAllData() {
  await ensureDefaultCategories();
  const db = await openDatabase();
  const tx = db.transaction(
    ['categories', 'items', 'sessions', 'details', 'drafts', 'settings'],
    'readonly'
  );

  const [categories, items, sessions, details, draft, settingsList] = await Promise.all([
    promisifyRequest(tx.objectStore('categories').getAll()),
    promisifyRequest(tx.objectStore('items').getAll()),
    promisifyRequest(tx.objectStore('sessions').getAll()),
    promisifyRequest(tx.objectStore('details').getAll()),
    promisifyRequest(tx.objectStore('drafts').get('current')),
    promisifyRequest(tx.objectStore('settings').getAll())
  ]);

  categories.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const settings = {};
  for (const entry of settingsList) {
    settings[entry.key] = entry.value;
  }

  return {
    categories,
    items,
    sessions,
    details,
    draft: draft || null,
    settings
  };
}

/**
 * 立即保存进行中草稿（开始、暂停、继续、切换、结束、填写草稿总结时调用）
 * @param {Object | null} draft
 */
export async function saveDraft(draft) {
  const db = await openDatabase();
  const tx = db.transaction(['drafts'], 'readwrite');
  const store = tx.objectStore('drafts');
  if (!draft) {
    store.delete('current');
  } else {
    const plain = clonePlain(draft);
    plain.id = 'current';
    store.put(plain);
  }
  await waitTransaction(tx);
}

/**
 * 保存或更新自定义项目 / 曲目（保持稳定 id，改名或归档不丢失历史关联）
 * @param {Object} item
 */
export async function saveItem(item) {
  const db = await openDatabase();
  const tx = db.transaction(['items'], 'readwrite');
  tx.objectStore('items').put(clonePlain(item));
  await waitTransaction(tx);
}

/**
 * 保存设置项
 * @param {string} key
 * @param {any} value
 */
export async function saveSetting(key, value) {
  const db = await openDatabase();
  const tx = db.transaction(['settings'], 'readwrite');
  tx.objectStore('settings').put({ key, value: clonePlain(value) });
  await waitTransaction(tx);
}

/**
 * 原子保存一场练习及其全部明细（支持新建、连点幂等保存、后续编辑更正）
 * 若 clearCurrentDraft 为 true 且当前草稿与该 sessionId 匹配，同时在同一事务内清除草稿。
 *
 * @param {Object} session - 练习场次对象（含固定 id）
 * @param {Object[]} sessionDetails - 该场次的全部练习明细
 * @param {Object} [options]
 * @param {boolean} [options.clearDraft=false] - 是否同时清除 current 草稿
 */
export async function saveSessionWithDetails(session, sessionDetails, options = {}) {
  const db = await openDatabase();
  const storeNames = options.clearDraft
    ? ['sessions', 'details', 'drafts']
    : ['sessions', 'details'];
  const tx = db.transaction(storeNames, 'readwrite');

  const sessionStore = tx.objectStore('sessions');
  const detailStore = tx.objectStore('details');
  const bySessionIdx = detailStore.index('by_session');

  // 1. 先删除该 sessionId 原有的所有明细（保证修改/连点保存幂等不重复追加）
  const oldKeys = await promisifyRequest(bySessionIdx.getAllKeys(session.id));
  for (const key of oldKeys) {
    detailStore.delete(key);
  }

  // 2. 写入场次记录（相同 session.id 直接覆盖）
  sessionStore.put(clonePlain(session));

  // 3. 写入最新明细列表
  for (const d of sessionDetails) {
    detailStore.put(clonePlain(d));
  }

  // 4. 若来自实时计时收琴，同事务清除草稿
  if (options.clearDraft) {
    tx.objectStore('drafts').delete('current');
  }

  await waitTransaction(tx);
}

/**
 * 删除指定场次及其全部关联明细
 * @param {string} sessionId
 */
export async function deleteSessionById(sessionId) {
  const db = await openDatabase();
  const tx = db.transaction(['sessions', 'details'], 'readwrite');
  tx.objectStore('sessions').delete(sessionId);
  const detailStore = tx.objectStore('details');
  const oldKeys = await promisifyRequest(detailStore.index('by_session').getAllKeys(sessionId));
  for (const key of oldKeys) {
    detailStore.delete(key);
  }
  await waitTransaction(tx);
}

/**
 * 完整备份原子覆盖恢复（仅在校验全部通过并由用户确认后调用；若事务失败自动回滚保留原数据）
 * @param {{categories: Object[], items: Object[], sessions: Object[], details: Object[], settings?: Object}} payload
 */
export async function replaceAllDataAtomically(payload) {
  const db = await openDatabase();
  const tx = db.transaction(
    ['categories', 'items', 'sessions', 'details', 'drafts', 'settings'],
    'readwrite'
  );

  const catStore = tx.objectStore('categories');
  const itemStore = tx.objectStore('items');
  const sessionStore = tx.objectStore('sessions');
  const detailStore = tx.objectStore('details');
  const draftStore = tx.objectStore('drafts');
  const settingStore = tx.objectStore('settings');

  catStore.clear();
  itemStore.clear();
  sessionStore.clear();
  detailStore.clear();
  draftStore.clear();
  settingStore.clear();

  // 确保默认分类都在
  const mergedCats = new Map();
  for (const c of DEFAULT_CATEGORIES) {
    mergedCats.set(c.id, clonePlain(c));
  }
  for (const c of payload.categories || []) {
    mergedCats.set(c.id, clonePlain(c));
  }
  for (const c of mergedCats.values()) {
    catStore.put(c);
  }

  for (const item of payload.items || []) {
    itemStore.put(clonePlain(item));
  }
  for (const s of payload.sessions || []) {
    sessionStore.put(clonePlain(s));
  }
  for (const d of payload.details || []) {
    detailStore.put(clonePlain(d));
  }
  if (payload.settings && typeof payload.settings === 'object') {
    for (const [k, v] of Object.entries(payload.settings)) {
      settingStore.put({ key: k, value: clonePlain(v) });
    }
  }

  await waitTransaction(tx);
}

/**
 * 清空所有业务数据并重置回默认空环境（便于测试验收 T09 空环境恢复或用户重置）
 */
export async function resetToEmptyEnvironment() {
  await replaceAllDataAtomically({
    categories: DEFAULT_CATEGORIES,
    items: [],
    sessions: [],
    details: [],
    settings: {}
  });
}

/**
 * 练琴记录 V1 - 默认分类与通用工具函数
 *
 * 数据模型（JSDoc 类型约定）：
 *
 * @typedef {'basics' | 'sight_reading' | 'repertoire' | 'free_play' | string} CategoryId
 *
 * @typedef {Object} Category
 * @property {CategoryId} id - 稳定分类编号
 * @property {string} name - 分类显示名
 * @property {number} sortOrder - 排序
 * @property {'builtin' | 'custom'} kind - 内置或扩展
 *
 * @typedef {Object} PracticeItem
 * @property {string} id - 稳定编号（改名不改编号）
 * @property {string} name - 名称（曲名或自定义子项名）
 * @property {CategoryId} categoryId - 所属分类（曲目固定为 'repertoire'，自定义项目可属任意分类）
 * @property {'piece' | 'subitem'} itemType - 'piece' 为常驻曲目，'subitem' 为分类子项
 * @property {'active' | 'archived'} status - 在练 ('active') 或归档 ('archived')
 * @property {number} createdAt - 创建时间戳 (ms)
 * @property {number} updatedAt - 更新时间戳 (ms)
 *
 * @typedef {Object} TimeSegment
 * @property {number} startAt - 开始时间戳 (ms)
 * @property {number | null} endAt - 结束时间戳 (ms)，null 表示仍在进行中
 *
 * @typedef {Object} SubSegment
 * @property {string} targetKey - 计时目标键，如 'cat:basics' | 'item:item_xxx' | 'piece:piece_xxx'
 * @property {CategoryId} categoryId - 所属分类编号
 * @property {string | null} itemId - 自定义子项编号（可空）
 * @property {string | null} pieceId - 曲目编号（可空）
 * @property {number} startAt - 开始时间戳 (ms)
 * @property {number | null} endAt - 结束时间戳 (ms)
 *
 * @typedef {Object} DraftState
 * @property {string} id - 固定为 'current'
 * @property {string} sessionId - 预生成的唯一场次编号
 * @property {'running' | 'paused' | 'finishing'} status - 当前草稿状态
 * @property {string} localDate - 开始练习时的本地日期 YYYY-MM-DD
 * @property {number} startedAt - 整场开始时间戳 (ms)
 * @property {number | null} endedAt - 点「结束」时的时间戳 (ms)
 * @property {number} lastStateChangedAt - 最近一次状态变更时间 (ms)
 * @property {string | null} activeTargetKey - 当前正在计时的分项键（暂停时保留以便继续恢复）
 * @property {TimeSegment[]} activeSegments - 整场有效计时段列表（每段 [startAt, endAt]）
 * @property {TimeSegment[]} pauseSegments - 暂停段列表（每段休息起止，便于核对）
 * @property {SubSegment[]} subSegments - 分项计时段列表
 * @property {number | null} manualTotalSeconds - 收琴核对时用户手动修正的总有效秒数（null 表示沿用计时值）
 * @property {Object.<string, {practiced: boolean, seconds: number | null, source: 'timed' | 'estimated' | 'unfilled'}>} reviewEntries - 收琴阶段的勾选与分项秒数草稿
 * @property {string} note - 未提交的「今天练了什么」
 * @property {string} nextTask - 未提交的「下次先练什么」
 *
 * @typedef {Object} PracticeSession
 * @property {string} id - 唯一场次编号
 * @property {string} localDate - 本地练习日期 YYYY-MM-DD
 * @property {number | null} startedAt - 开始时间戳（补录可为 null）
 * @property {number | null} endedAt - 结束时间戳（补录可为 null）
 * @property {number} effectiveSeconds - 有效练习秒数（修正后取代原值参与汇总）
 * @property {number | null} rawTimedSeconds - 原始计时秒数（仅计时场次保留，补录为 null）
 * @property {'timed' | 'manual'} source - 来源：计时 ('timed') 或补录 ('manual')
 * @property {boolean} isCorrected - 是否经过手动修正总时长或明细后重算
 * @property {string} note - 原始笔记（今天练了什么）
 * @property {string} nextTask - 下次任务（下次先练什么）
 * @property {number} createdAt - 首次保存时间戳 (ms)
 * @property {number} updatedAt - 最后修改时间戳 (ms)
 *
 * @typedef {Object} SessionDetail
 * @property {string} id - 明细唯一编号
 * @property {string} sessionId - 所属场次编号
 * @property {CategoryId} categoryId - 分类编号
 * @property {string | null} itemId - 自定义项目编号（整类勾选或曲目时为 null，自定义子项时为该子项编号）
 * @property {string | null} pieceId - 曲目编号（曲目练习具体曲目时非空，其余为 null）
 * @property {boolean} practiced - 是否练过
 * @property {number | null} allocatedSeconds - 分配秒数（未知未填时为 null）
 * @property {'timed' | 'estimated' | 'unfilled'} durationSource - 秒数来源：计时、估算、未填
 */

/** @type {Category[]} */
export const DEFAULT_CATEGORIES = [
  {
    id: 'basics',
    name: '基本功',
    sortOrder: 1,
    kind: 'builtin',
    hint: '音阶、琶音、手指独立性可按需添加子项'
  },
  {
    id: 'sight_reading',
    name: '视奏与音乐基础',
    sortOrder: 2,
    kind: 'builtin',
    hint: '整类可勾选，想细记再区分视奏、节奏和乐理'
  },
  {
    id: 'repertoire',
    name: '曲目练习',
    sortOrder: 3,
    kind: 'builtin',
    hint: '展示正在练的曲名，支持多选和随手加曲'
  },
  {
    id: 'free_play',
    name: '自由弹奏',
    sortOrder: 4,
    kind: 'builtin',
    hint: '随手弹几分钟也能存，不强制填曲名'
  }
];

export const APP_BACKUP_SCHEMA = 'piano-practice-log-backup';
export const APP_BACKUP_VERSION = 1;

/**
 * 可注入的时间源（便于验收测试模拟锁屏、跨天、休息与长耗时，正常运行时走 Date.now()）
 */
let customNowProvider = null;

export function setNowProvider(fn) {
  customNowProvider = typeof fn === 'function' ? fn : null;
}

export function getNow() {
  if (customNowProvider) {
    return customNowProvider();
  }
  return Date.now();
}

/**
 * 生成稳定唯一编号
 * @param {string} prefix
 * @returns {string}
 */
export function generateId(prefix = 'id') {
  const ts = getNow().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}_${rand}`;
}

/**
 * 将时间戳转为本地日期字符串 YYYY-MM-DD
 * @param {number} timestampMs
 * @returns {string}
 */
export function toLocalDateString(timestampMs) {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 获取相对于某个本地日期偏移天数的 YYYY-MM-DD
 * @param {string} baseDateStr
 * @param {number} offsetDays
 * @returns {string}
 */
export function shiftLocalDate(baseDateStr, offsetDays) {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + offsetDays);
  return toLocalDateString(dt.getTime());
}

/**
 * 格式化本地时分 HH:MM
 * @param {number | null} timestampMs
 * @returns {string}
 */
export function formatTimeHM(timestampMs) {
  if (!timestampMs) return '';
  const d = new Date(timestampMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * 格式化秒数为计时器数字 MM:SS 或 HH:MM:SS
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatClock(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds || 0));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * 格式化秒数为友好的中文时长描述（用于统计、收琴、列表）
 * @param {number | null | undefined} totalSeconds
 * @param {Object} [opts]
 * @param {boolean} [opts.approx=false]
 * @returns {string}
 */
export function formatDurationCN(totalSeconds, opts = {}) {
  if (totalSeconds === null || totalSeconds === undefined) {
    return '时长未知';
  }
  const sec = Math.max(0, Math.round(totalSeconds));
  const prefix = opts.approx ? '约 ' : '';
  if (sec === 0) {
    return `${prefix}0 分钟`;
  }
  if (sec < 60) {
    return `${prefix}${sec} 秒`;
  }
  const totalMinutes = Math.round(sec / 60);
  if (totalMinutes < 60) {
    // 如果不是整分钟且在 10 分钟以内，仅在需要精确提示时可保留分钟四舍五入
    return `${prefix}${totalMinutes} 分钟`;
  }
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (m === 0) {
    return `${prefix}${h} 小时`;
  }
  return `${prefix}${h} 小时 ${m} 分钟`;
}

/**
 * 秒数转分钟输入框显示值（保留最多 1 位小数，整分钟显示整数）
 * @param {number | null | undefined} seconds
 * @returns {string}
 */
export function secondsToMinutesInput(seconds) {
  if (seconds === null || seconds === undefined) return '';
  const mins = seconds / 60;
  if (Math.abs(mins - Math.round(mins)) < 0.005) {
    return String(Math.round(mins));
  }
  return Number(mins.toFixed(1)).toString();
}

/**
 * 解析分钟输入字符串为秒数
 * @param {string | number | null | undefined} val
 * @returns {number | null} null 表示留空（未填）
 */
export function parseMinutesInputToSeconds(val) {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (str === '') return null;
  const num = Number(str);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num * 60);
}

/**
 * 构造分项唯一目标键 targetKey
 * @param {{categoryId: string, itemId?: string | null, pieceId?: string | null}} ref
 * @returns {string}
 */
export function buildTargetKey({ categoryId, itemId = null, pieceId = null }) {
  if (pieceId) return `piece:${pieceId}`;
  if (itemId) return `item:${itemId}`;
  return `cat:${categoryId}`;
}

/**
 * 从 targetKey 还原引用结构
 * @param {string} targetKey
 * @param {PracticeItem[]} items
 * @returns {{categoryId: string, itemId: string | null, pieceId: string | null}}
 */
export function parseTargetKey(targetKey, items = []) {
  if (targetKey.startsWith('piece:')) {
    const pieceId = targetKey.slice('piece:'.length);
    return { categoryId: 'repertoire', itemId: null, pieceId };
  }
  if (targetKey.startsWith('item:')) {
    const itemId = targetKey.slice('item:'.length);
    const found = items.find((i) => i.id === itemId);
    return {
      categoryId: found ? found.categoryId : 'basics',
      itemId,
      pieceId: null
    };
  }
  if (targetKey.startsWith('cat:')) {
    return {
      categoryId: targetKey.slice('cat:'.length),
      itemId: null,
      pieceId: null
    };
  }
  return { categoryId: 'basics', itemId: null, pieceId: null };
}

/**
 * 深拷贝纯数据对象（避免 Vue Proxy 写入 IndexedDB 报错）
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function clonePlain(obj) {
  if (obj === null || obj === undefined) return obj;
  return JSON.parse(JSON.stringify(obj));
}

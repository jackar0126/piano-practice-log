/**
 * 练琴记录 V1 - 数据导出 (CSV) 与完整备份/恢复校验 (JSON)
 *
 * 严格遵循《练琴记录_V1_开发交接.md》第 04 节规范：
 * 1. CSV 用于分析：分别导出「场次表」和「明细表」，用场次编号 (session_id) 关联。
 *    总时长只放在场次表中，便于以后计算每首曲子练了多少次、记了多久。
 * 2. 完整备份用于恢复：带版本号的 JSON 保存历史（sessions + details）、曲目与自定义项目（items）、分类（categories）和设置（settings）。
 *    导入前严格校验格式、编号关联与版本，生成范围摘要及覆盖提示；取消或校验失败时绝不改动原数据。
 */

import {
  APP_BACKUP_SCHEMA,
  APP_BACKUP_VERSION,
  DEFAULT_CATEGORIES,
  formatTimeHM
} from './models.js';

/**
 * CSV 单元格安全转义（支持逗号、双引号、换行）
 * @param {any} val
 * @returns {string}
 */
function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * 构建带 UTF-8 BOM 的 CSV 文本（确保手机/Excel/Numbers 打开中文不乱码）
 * @param {string[]} headers
 * @param {any[][]} rows
 * @returns {string}
 */
function buildCsvContent(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * 生成「练习场次表 CSV」和「练习明细表 CSV」
 * 总时长只放在场次表中！明细表只放分配秒数/分钟与来源，用 session_id 关联。
 */
export function generateAnalysisCsvFiles({ sessions = [], details = [], items = [], categories = [] }) {
  const catNameMap = new Map(categories.map((c) => [c.id, c.name]));
  const itemMap = new Map(items.map((i) => [i.id, i]));

  const sortedSessions = [...sessions].sort((a, b) => {
    if (a.localDate !== b.localDate) return a.localDate.localeCompare(b.localDate);
    return (a.startedAt || a.createdAt || 0) - (b.startedAt || b.createdAt || 0);
  });

  const sessionHeaders = [
    'session_id',
    'local_date',
    'start_time',
    'end_time',
    'effective_seconds',
    'effective_minutes',
    'source',
    'is_corrected',
    'note',
    'next_task'
  ];

  const sessionRows = sortedSessions.map((s) => [
    s.id,
    s.localDate,
    s.startedAt ? formatTimeHM(s.startedAt) : '',
    s.endedAt ? formatTimeHM(s.endedAt) : '',
    s.effectiveSeconds,
    Number((s.effectiveSeconds / 60).toFixed(2)),
    s.source === 'manual' ? '补录' : '计时',
    s.isCorrected ? '是' : '否',
    s.note || '',
    s.nextTask || ''
  ]);

  const validSessionMap = new Map(sortedSessions.map((s) => [s.id, s]));

  const detailHeaders = [
    'detail_id',
    'session_id',
    'local_date',
    'category_id',
    'category_name',
    'item_id',
    'item_name',
    'piece_id',
    'piece_name',
    'piece_status',
    'practiced',
    'allocated_seconds',
    'allocated_minutes',
    'duration_source'
  ];

  const sourceLabelMap = {
    timed: '计时',
    estimated: '估算',
    unfilled: '未填'
  };

  const detailRows = details
    .filter((d) => validSessionMap.has(d.sessionId))
    .map((d) => {
      const sess = validSessionMap.get(d.sessionId);
      const subItem = d.itemId ? itemMap.get(d.itemId) : null;
      const piece = d.pieceId ? itemMap.get(d.pieceId) : null;
      const allocSec = d.allocatedSeconds !== null && d.allocatedSeconds !== undefined
        ? d.allocatedSeconds
        : '';
      const allocMin = allocSec !== '' ? Number((Number(allocSec) / 60).toFixed(2)) : '';

      return [
        d.id,
        d.sessionId,
        sess ? sess.localDate : '',
        d.categoryId,
        catNameMap.get(d.categoryId) || d.categoryId,
        d.itemId || '',
        subItem ? subItem.name : '',
        d.pieceId || '',
        piece ? piece.name : '',
        piece ? (piece.status === 'archived' ? '已归档' : '在练') : '',
        d.practiced ? '1' : '0',
        allocSec,
        allocMin,
        sourceLabelMap[d.durationSource] || d.durationSource || '未填'
      ];
    });

  return {
    sessionsCsv: buildCsvContent(sessionHeaders, sessionRows),
    detailsCsv: buildCsvContent(detailHeaders, detailRows),
    sessionCount: sessionRows.length,
    detailCount: detailRows.length
  };
}

/**
 * 构建带版本号的完整 JSON 备份对象
 */
export function buildFullBackupJson({ categories = [], items = [], sessions = [], details = [], settings = {} }, exportedAtMs = Date.now()) {
  const payload = {
    schema: APP_BACKUP_SCHEMA,
    version: APP_BACKUP_VERSION,
    exportedAt: new Date(exportedAtMs).toISOString(),
    data: {
      categories,
      items,
      sessions,
      details,
      settings
    }
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 严格校验导入的完整备份 JSON 文本
 * 检查项：
 * 1. JSON 语法完整性（损坏文件直接拦截）
 * 2. schema 标识与版本号兼容性（仅接受 schema === APP_BACKUP_SCHEMA 且 version === 1）
 * 3. 核心数组结构（categories, items, sessions, details 必须为数组）
 * 4. 字段合法性与编号唯一性/关联完整性：
 *    - 每个 session 必须有非空字符串 id、YYYY-MM-DD 格式 localDate、非负 effectiveSeconds
 *    - 每个 item 必须有非空字符串 id、name、categoryId、合法 itemType 与 status
 *    - 每个 detail 必须有非空字符串 id、sessionId，且 sessionId 必须存在于 sessions 中；
 *      若 detail.pieceId 非空，必须存在于 items 中（且为 piece）；
 *      若 detail.itemId 非空，必须存在于 items 中；
 *      detail.categoryId 必须存在于合并默认分类后的分类集合中。
 *
 * @param {string} rawJsonText
 * @returns {{ok: true, parsedData: Object, summary: {sessionCount: number, detailCount: number, pieceCount: number, subItemCount: number, dateRange: string, exportedAt: string}} | {ok: false, error: string}}
 */
export function validateBackupJson(rawJsonText) {
  if (!rawJsonText || typeof rawJsonText !== 'string') {
    return { ok: false, error: '文件内容为空或无法读取。' };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch (err) {
    return { ok: false, error: '备份文件已损坏：不是有效的 JSON 格式。原数据未受影响。' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '备份文件结构无效：缺少根对象。' };
  }

  if (parsed.schema !== APP_BACKUP_SCHEMA) {
    return { ok: false, error: '备份文件标识不匹配：不是「练琴记录」生成的完整备份文件。' };
  }

  if (typeof parsed.version !== 'number' || parsed.version > APP_BACKUP_VERSION || parsed.version < 1) {
    return {
      ok: false,
      error: `备份版本不兼容（文件版本：${parsed.version}，当前支持版本：1）。`
    };
  }

  const data = parsed.data;
  if (!data || typeof data !== 'object') {
    return { ok: false, error: '备份文件缺少 data 数据段。' };
  }

  const { categories, items, sessions, details, settings } = data;
  if (!Array.isArray(categories) || !Array.isArray(items) || !Array.isArray(sessions) || !Array.isArray(details)) {
    return { ok: false, error: '备份文件核心表（分类/曲目/场次/明细）格式损坏，必须为数组。' };
  }

  // 1. 校验分类集合
  const validCatIds = new Set(DEFAULT_CATEGORIES.map((c) => c.id));
  for (const c of categories) {
    if (!c || typeof c.id !== 'string' || !c.id.trim() || typeof c.name !== 'string' || !c.name.trim()) {
      return { ok: false, error: '备份文件中的分类条目缺少有效编号或名称。' };
    }
    validCatIds.add(c.id);
  }

  // 2. 校验项目与曲目
  const validItemMap = new Map();
  let pieceCount = 0;
  let subItemCount = 0;
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim()) {
      return { ok: false, error: '备份文件中的曲目或自定义项目缺少有效编号或名称。' };
    }
    if (!validCatIds.has(item.categoryId)) {
      return { ok: false, error: `项目「${item.name}」关联了不存在的分类编号 (${item.categoryId})。` };
    }
    if (item.itemType !== 'piece' && item.itemType !== 'subitem') {
      return { ok: false, error: `项目「${item.name}」的类型标识 (${item.itemType}) 非法。` };
    }
    if (item.status !== 'active' && item.status !== 'archived') {
      return { ok: false, error: `项目「${item.name}」的状态标识 (${item.status}) 非法。` };
    }
    if (validItemMap.has(item.id)) {
      return { ok: false, error: `备份文件中存在重复的项目/曲目编号 (${item.id})。` };
    }
    validItemMap.set(item.id, item);
    if (item.itemType === 'piece') pieceCount += 1;
    else subItemCount += 1;
  }

  // 3. 校验练习场次
  const validSessionIds = new Set();
  const dates = [];
  for (const s of sessions) {
    if (!s || typeof s.id !== 'string' || !s.id.trim()) {
      return { ok: false, error: '备份文件中存在缺少唯一编号的练习场次。' };
    }
    if (validSessionIds.has(s.id)) {
      return { ok: false, error: `备份文件中存在重复的场次编号 (${s.id})。` };
    }
    if (typeof s.localDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.localDate)) {
      return { ok: false, error: `场次 (${s.id}) 的练习日期格式非法 (${s.localDate})。` };
    }
    if (typeof s.effectiveSeconds !== 'number' || !Number.isFinite(s.effectiveSeconds) || s.effectiveSeconds < 0) {
      return { ok: false, error: `场次 (${s.id}) 的有效秒数非法。` };
    }
    validSessionIds.add(s.id);
    dates.push(s.localDate);
  }

  // 4. 校验练习明细与编号关联完整性
  for (const d of details) {
    if (!d || typeof d.id !== 'string' || !d.id.trim()) {
      return { ok: false, error: '备份文件中存在缺少编号的练习明细。' };
    }
    if (!validSessionIds.has(d.sessionId)) {
      return { ok: false, error: `练习明细 (${d.id}) 关联的场次编号 (${d.sessionId}) 在场次表中不存在。` };
    }
    if (!validCatIds.has(d.categoryId)) {
      return { ok: false, error: `练习明细 (${d.id}) 关联的分类编号 (${d.categoryId}) 不存在。` };
    }
    if (d.pieceId) {
      const piece = validItemMap.get(d.pieceId);
      if (!piece || piece.itemType !== 'piece') {
        return { ok: false, error: `练习明细 (${d.id}) 关联的曲目编号 (${d.pieceId}) 在曲目表中不存在。` };
      }
    }
    if (d.itemId) {
      const sub = validItemMap.get(d.itemId);
      if (!sub) {
        return { ok: false, error: `练习明细 (${d.id}) 关联的自定义项目编号 (${d.itemId}) 不存在。` };
      }
    }
    if (d.allocatedSeconds !== null && d.allocatedSeconds !== undefined) {
      if (typeof d.allocatedSeconds !== 'number' || !Number.isFinite(d.allocatedSeconds) || d.allocatedSeconds < 0) {
        return { ok: false, error: `练习明细 (${d.id}) 的分配秒数非法。` };
      }
    }
  }

  dates.sort();
  const dateRange = dates.length > 0
    ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} 至 ${dates[dates.length - 1]}`)
    : '无历史场次（空记录）';

  return {
    ok: true,
    parsedData: {
      categories,
      items,
      sessions,
      details,
      settings: settings && typeof settings === 'object' ? settings : {}
    },
    summary: {
      sessionCount: sessions.length,
      detailCount: details.length,
      pieceCount,
      subItemCount,
      dateRange,
      exportedAt: parsed.exportedAt || '未知时间'
    }
  };
}

/**
 * 触发浏览器下载文本文件
 * @param {string} filename
 * @param {string} content
 * @param {string} mimeType
 */
export function triggerBrowserDownload(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 200);
}

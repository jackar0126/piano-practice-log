/**
 * 练琴记录 V1 - 计时引擎、草稿状态机与统计汇总纯逻辑层
 *
 * 严格遵循《练琴记录_V1_开发交接.md》第 03 节和第 04 节规范：
 * 1. 记录每段起止时刻，用时间差还原有效秒数。以保存的时间点为准，避免锁屏后漏算或重复扣除休息。
 * 2. 练到 30 分钟绝不自动暂停。
 * 3. 暂停同时冻结总时长和当前分项，记住正在练的项目；暂停时不允许误触项目重新计时。
 * 4. 继续从点击时刻恢复总计时和原分项；支持多次暂停/继续，每段休息只扣一次。
 * 5. 换项目同一时刻结束旧分项、开始新分项；回到原曲累加之前的时间；再次点当前分项可停止分项，回到只计总时长。
 * 6. 计时中和暂停中都能直接点「结束」；点结束立即停止计时，填写总结的时间不计入练习。
 * 7. 统计规则：
 *    - 练琴日按开始时的本地日期归属（补录按所选日期），同日多场只计 1 个练琴日。
 *    - 同一场重复练同曲只计 1 次。
 *    - 只勾选算练过，时长未知留空（allocatedSeconds = null, durationSource = 'unfilled'）。
 *    - 手填标为估算（durationSource = 'estimated'），余时不平分。
 *    - 分项合计超过总时长时，拒绝保存并提示修改后再存。
 *    - 补录旧日期不覆盖较新练习的「下次先练」。
 */

import {
  generateId,
  toLocalDateString,
  buildTargetKey,
  parseTargetKey,
  clonePlain
} from './models.js';

/**
 * 创建新练习草稿（点击「开始练琴」）
 * @param {number} nowMs
 * @param {string | null} [initialTargetKey=null] - 默认 null（只计总时长），也可直接带项目启动
 * @param {Array} [items=[]]
 * @returns {import('./models.js').DraftState}
 */
export function createDraft(nowMs, initialTargetKey = null, items = []) {
  const sessionId = generateId('sess');
  const subSegments = [];
  if (initialTargetKey) {
    const parsed = parseTargetKey(initialTargetKey, items);
    subSegments.push({
      targetKey: initialTargetKey,
      categoryId: parsed.categoryId,
      itemId: parsed.itemId,
      pieceId: parsed.pieceId,
      startAt: nowMs,
      endAt: null
    });
  }

  return {
    id: 'current',
    sessionId,
    status: 'running',
    localDate: toLocalDateString(nowMs),
    startedAt: nowMs,
    endedAt: null,
    lastStateChangedAt: nowMs,
    activeTargetKey: initialTargetKey,
    activeSegments: [{ startAt: nowMs, endAt: null }],
    pauseSegments: [],
    subSegments,
    manualTotalSeconds: null,
    reviewEntries: {},
    checkedKeysDuringRun: initialTargetKey ? [initialTargetKey] : [],
    note: '',
    nextTask: ''
  };
}

/**
 * 在练习途中切换勾选标记（不干扰计时，也可作为快速标记）
 * @param {import('./models.js').DraftState} draft
 * @param {string} targetKey
 * @returns {import('./models.js').DraftState}
 */
export function toggleDraftQuickCheck(draft, targetKey) {
  const next = clonePlain(draft);
  const set = new Set(next.checkedKeysDuringRun || []);
  if (set.has(targetKey)) {
    set.delete(targetKey);
  } else {
    set.add(targetKey);
  }
  next.checkedKeysDuringRun = Array.from(set);
  return next;
}

/**
 * 暂停练习（同时冻结总时长和当前分项，记住 activeTargetKey）
 * @param {import('./models.js').DraftState} draft
 * @param {number} nowMs
 * @returns {import('./models.js').DraftState}
 */
export function pauseDraft(draft, nowMs) {
  if (!draft || draft.status !== 'running') return draft;
  const next = clonePlain(draft);
  const safeNow = Math.max(nowMs, next.lastStateChangedAt);

  // 关闭当前未闭合的总计时段
  for (const seg of next.activeSegments) {
    if (seg.endAt === null) {
      seg.endAt = Math.max(seg.startAt, safeNow);
    }
  }
  // 关闭当前未闭合的分项计时段，但保留 next.activeTargetKey 以便「继续」时自动恢复原分项
  for (const sub of next.subSegments) {
    if (sub.endAt === null) {
      sub.endAt = Math.max(sub.startAt, safeNow);
    }
  }

  next.pauseSegments.push({ startAt: safeNow, endAt: null });
  next.status = 'paused';
  next.lastStateChangedAt = safeNow;
  return next;
}

/**
 * 继续练习（从点击时刻恢复总计时和暂停前记住的原分项）
 * @param {import('./models.js').DraftState} draft
 * @param {number} nowMs
 * @param {Array} [items=[]]
 * @returns {import('./models.js').DraftState}
 */
export function resumeDraft(draft, nowMs, items = []) {
  if (!draft || draft.status !== 'paused') return draft;
  const next = clonePlain(draft);
  const safeNow = Math.max(nowMs, next.lastStateChangedAt);

  // 闭合当前休息段
  for (const p of next.pauseSegments) {
    if (p.endAt === null) {
      p.endAt = Math.max(p.startAt, safeNow);
    }
  }

  // 开启新的有效总计时段
  next.activeSegments.push({ startAt: safeNow, endAt: null });

  // 若暂停前有正在练的分项，同一时刻恢复该分项新计时段
  if (next.activeTargetKey) {
    const parsed = parseTargetKey(next.activeTargetKey, items);
    next.subSegments.push({
      targetKey: next.activeTargetKey,
      categoryId: parsed.categoryId,
      itemId: parsed.itemId,
      pieceId: parsed.pieceId,
      startAt: safeNow,
      endAt: null
    });
  }

  next.status = 'running';
  next.lastStateChangedAt = safeNow;
  return next;
}

/**
 * 切换或停止分项计时
 * - 暂停状态下严格禁止误触项目重新计时（直接原样返回）
 * - 若点击的是当前正在计时的 targetKey，则停止分项计时，回到只计总时长
 * - 若点击的是新 targetKey，同一时刻结束旧分项、开始新分项
 *
 * @param {import('./models.js').DraftState} draft
 * @param {string | null} targetKey
 * @param {number} nowMs
 * @param {Array} [items=[]]
 * @returns {import('./models.js').DraftState}
 */
export function switchDraftSubItem(draft, targetKey, nowMs, items = []) {
  if (!draft || draft.status !== 'running') {
    // 暂停中或已结束收琴时不允许切换分项计时器
    return draft;
  }
  const next = clonePlain(draft);
  const safeNow = Math.max(nowMs, next.lastStateChangedAt);

  // 闭合任何正在进行的旧分项段
  for (const sub of next.subSegments) {
    if (sub.endAt === null) {
      sub.endAt = Math.max(sub.startAt, safeNow);
    }
  }

  // 如果再次点击同一个项目，或显式传 null -> 停止分项，回到只计总时长
  const nextKey = next.activeTargetKey === targetKey ? null : targetKey;
  next.activeTargetKey = nextKey;

  if (nextKey) {
    const parsed = parseTargetKey(nextKey, items);
    next.subSegments.push({
      targetKey: nextKey,
      categoryId: parsed.categoryId,
      itemId: parsed.itemId,
      pieceId: parsed.pieceId,
      startAt: safeNow,
      endAt: null
    });
    const checked = new Set(next.checkedKeysDuringRun || []);
    checked.add(nextKey);
    next.checkedKeysDuringRun = Array.from(checked);
  }

  next.lastStateChangedAt = safeNow;
  return next;
}

/**
 * 计算草稿在给定时刻 nowMs 的实时有效总秒数、当前暂停已停时长、以及各分项累计计时秒数
 * 以保存的时间戳差值为准，避免锁屏漏算或重复扣除休息。
 *
 * @param {import('./models.js').DraftState | null} draft
 * @param {number} nowMs
 */
export function computeDraftMetrics(draft, nowMs) {
  if (!draft) {
    return {
      totalEffectiveSeconds: 0,
      currentPauseSeconds: 0,
      totalPausedSeconds: 0,
      subItemSecondsMap: {},
      activeTargetSeconds: 0
    };
  }

  let totalMs = 0;
  for (const seg of draft.activeSegments || []) {
    const end = seg.endAt !== null ? seg.endAt : (draft.status === 'running' ? Math.max(nowMs, seg.startAt) : seg.startAt);
    totalMs += Math.max(0, end - seg.startAt);
  }

  let totalPauseMs = 0;
  let currentPauseMs = 0;
  for (const p of draft.pauseSegments || []) {
    if (p.endAt !== null) {
      totalPauseMs += Math.max(0, p.endAt - p.startAt);
    } else if (draft.status === 'paused') {
      const cur = Math.max(0, nowMs - p.startAt);
      currentPauseMs = cur;
      totalPauseMs += cur;
    }
  }

  /** @type {Object.<string, number>} */
  const subMsMap = {};
  for (const sub of draft.subSegments || []) {
    const end = sub.endAt !== null ? sub.endAt : (draft.status === 'running' ? Math.max(nowMs, sub.startAt) : sub.startAt);
    const delta = Math.max(0, end - sub.startAt);
    subMsMap[sub.targetKey] = (subMsMap[sub.targetKey] || 0) + delta;
  }

  /** @type {Object.<string, number>} */
  const subItemSecondsMap = {};
  for (const [k, ms] of Object.entries(subMsMap)) {
    subItemSecondsMap[k] = Math.round(ms / 1000);
  }

  const totalEffectiveSeconds = Math.round(totalMs / 1000);
  const activeTargetSeconds = draft.activeTargetKey
    ? (subItemSecondsMap[draft.activeTargetKey] || 0)
    : 0;

  return {
    totalEffectiveSeconds,
    currentPauseSeconds: Math.round(currentPauseMs / 1000),
    totalPausedSeconds: Math.round(totalPauseMs / 1000),
    subItemSecondsMap,
    activeTargetSeconds
  };
}

/**
 * 点击「结束」进入收琴核对状态（running 和 paused 均可直接结束，不必先点继续）
 * 点结束立即冻结所有时间段，后续填写总结的时间绝不计入练习。
 * 已计时的项目自动勾选并带入计时秒数（source='timed'），途中手动勾过但未计时的项目也保留勾选（seconds=null, source='unfilled'）。
 *
 * @param {import('./models.js').DraftState} draft
 * @param {number} nowMs
 * @returns {import('./models.js').DraftState}
 */
export function finishDraftToReview(draft, nowMs) {
  if (!draft) return draft;
  if (draft.status === 'finishing') return draft;

  const next = clonePlain(draft);
  const safeNow = Math.max(nowMs, next.lastStateChangedAt);

  if (next.status === 'running') {
    for (const seg of next.activeSegments) {
      if (seg.endAt === null) {
        seg.endAt = Math.max(seg.startAt, safeNow);
      }
    }
    for (const sub of next.subSegments) {
      if (sub.endAt === null) {
        sub.endAt = Math.max(sub.startAt, safeNow);
      }
    }
  } else if (next.status === 'paused') {
    for (const p of next.pauseSegments) {
      if (p.endAt === null) {
        p.endAt = Math.max(p.startAt, safeNow);
      }
    }
  }

  next.status = 'finishing';
  next.endedAt = safeNow;
  next.lastStateChangedAt = safeNow;

  // 计算凝固后的计时结果，初始化收琴核对表单
  const metrics = computeDraftMetrics(next, safeNow);
  next.manualTotalSeconds = metrics.totalEffectiveSeconds;

  const reviewEntries = {};
  const checkedSet = new Set(next.checkedKeysDuringRun || []);

  for (const [targetKey, sec] of Object.entries(metrics.subItemSecondsMap)) {
    if (sec > 0 || checkedSet.has(targetKey)) {
      reviewEntries[targetKey] = {
        practiced: true,
        seconds: sec > 0 ? sec : null,
        timedSeconds: sec > 0 ? sec : null,
        source: sec > 0 ? 'timed' : 'unfilled'
      };
    }
  }

  for (const targetKey of checkedSet) {
    if (!reviewEntries[targetKey]) {
      reviewEntries[targetKey] = {
        practiced: true,
        seconds: null,
        timedSeconds: null,
        source: 'unfilled'
      };
    }
  }

  next.reviewEntries = reviewEntries;
  return next;
}

/**
 * 校验并构建待保存的场次与明细对象（同时适用于：实时计时收琴保存、补录新场次、历史场次编辑更正）
 *
 * 校验规则：
 * 1. 总有效时长必须 >= 0（整数秒）。
 * 2. 所有已勾选项目的分配秒数之和不得超过总有效时长（防止重复累计：提示修改后再存）。
 * 3. 只记总时长、不勾任何项目也允许保存（details 为空数组）。
 * 4. 笔记与下次任务选填，全空也能存。
 * 5. 同一场每个 targetKey 最多生成一条汇总明细，确保同一场重复练同曲只计 1 次，时间累加。
 *
 * @param {Object} params
 * @param {string} params.sessionId - 唯一场次编号
 * @param {string} params.localDate - YYYY-MM-DD
 * @param {number | null} params.startedAt
 * @param {number | null} params.endedAt
 * @param {number} params.effectiveSeconds - 用户确认后的有效总秒数
 * @param {number | null} params.rawTimedSeconds - 原始计时总秒数（补录为 null）
 * @param {'timed' | 'manual'} params.source - 场次来源
 * @param {string} params.note
 * @param {string} params.nextTask
 * @param {Object.<string, {practiced: boolean, seconds: number | null, timedSeconds?: number | null, source?: string}>} params.entriesMap
 * @param {Array} params.items - 当前全部项目与曲目列表（用于解析 targetKey 对应的 categoryId/itemId/pieceId）
 * @param {number} params.nowMs
 * @param {number} [params.existingCreatedAt]
 * @returns {{ok: true, session: Object, details: Object[], allocatedSumSeconds: number, unallocatedSeconds: number} | {ok: false, error: string}}
 */
export function buildValidatedSessionPayload(params) {
  const {
    sessionId,
    localDate,
    startedAt = null,
    endedAt = null,
    effectiveSeconds,
    rawTimedSeconds = null,
    source,
    note = '',
    nextTask = '',
    entriesMap = {},
    items = [],
    nowMs,
    existingCreatedAt = null
  } = params;

  if (!localDate || !/^\d{4}-\d{2}-\d{2}$/.test(localDate)) {
    return { ok: false, error: '请选择有效的练习日期（YYYY-MM-DD）。' };
  }

  if (!Number.isFinite(effectiveSeconds) || effectiveSeconds < 0) {
    return { ok: false, error: '总时长无效，请填写不小于 0 的时长。' };
  }

  const finalEffectiveSec = Math.round(effectiveSeconds);

  let allocatedSumSeconds = 0;
  const details = [];

  for (const [targetKey, entry] of Object.entries(entriesMap)) {
    if (!entry || !entry.practiced) continue;

    let allocSec = null;
    if (entry.seconds !== null && entry.seconds !== undefined && entry.seconds !== '') {
      if (!Number.isFinite(entry.seconds) || entry.seconds < 0) {
        return { ok: false, error: '分项时长不能为负数，请检查输入。' };
      }
      allocSec = Math.round(entry.seconds);
    }

    if (allocSec !== null) {
      allocatedSumSeconds += allocSec;
    }

    // 判断该分项秒数来源：
    // - 未填时长 -> 'unfilled'
    // - 补录场次填了时长 -> 'estimated'
    // - 计时场次：若与原始分项计时秒数一致且为计时所得 -> 'timed'，若用户手动填/改了分钟 -> 'estimated'
    let durationSource = 'unfilled';
    if (allocSec !== null) {
      if (
        source === 'timed' &&
        entry.timedSeconds !== null &&
        entry.timedSeconds !== undefined &&
        Math.abs(allocSec - Math.round(entry.timedSeconds)) <= 2 &&
        entry.source === 'timed'
      ) {
        durationSource = 'timed';
      } else {
        durationSource = 'estimated';
      }
    }

    const parsed = parseTargetKey(targetKey, items);
    details.push({
      id: `${sessionId}__${targetKey}`,
      sessionId,
      categoryId: parsed.categoryId,
      itemId: parsed.itemId,
      pieceId: parsed.pieceId,
      practiced: true,
      allocatedSeconds: allocSec,
      durationSource
    });
  }

  // 防止重复累计：分项合计超过总时长时，拒绝保存并提示修改后再存
  if (allocatedSumSeconds > finalEffectiveSec) {
    const overSec = allocatedSumSeconds - finalEffectiveSec;
    const overMin = Number((overSec / 60).toFixed(1));
    return {
      ok: false,
      error: `分项时长合计（${Number((allocatedSumSeconds / 60).toFixed(1))} 分钟）超过了本场总有效时长（${Number((finalEffectiveSec / 60).toFixed(1))} 分钟），超出了 ${overMin} 分钟。请调整分项时长或总时长后再保存。`
    };
  }

  const isCorrected =
    source === 'timed' &&
    rawTimedSeconds !== null &&
    Math.abs(finalEffectiveSec - Math.round(rawTimedSeconds)) > 2;

  const session = {
    id: sessionId,
    localDate,
    startedAt,
    endedAt,
    effectiveSeconds: finalEffectiveSec,
    rawTimedSeconds,
    source,
    isCorrected,
    note: String(note || '').trim(),
    nextTask: String(nextTask || '').trim(),
    createdAt: existingCreatedAt || nowMs,
    updatedAt: nowMs
  };

  return {
    ok: true,
    session,
    details,
    allocatedSumSeconds,
    unallocatedSeconds: Math.max(0, finalEffectiveSec - allocatedSumSeconds)
  };
}

/**
 * 计算首页顶部应显示的「下次先练」任务
 * 规则：
 * - 取时间上最新一场练习留下的「下次先练」（按 localDate 降序 -> startedAt/createdAt 降序）
 * - 补录旧日期绝不覆盖较新练习的下次任务！
 * - 若最新一场没写下次任务，怎么办？
 *   文档 02 节明确：「准备练琴：顶部显示最近一场留下的『下次先练』。首次使用或上次没写时，直接显示开始按钮和补录入口。」
 *   因此严格取按练习时间排序的「最近一场（上次）」练习：若最近一场填写了 nextTask 则原样显示，若首次使用或最近一场没写则不显示旧任务。
 *
 * @param {import('./models.js').PracticeSession[]} sessions
 * @returns {{nextTask: string, fromSession: import('./models.js').PracticeSession | null}}
 */
export function resolveLatestNextTask(sessions) {
  if (!sessions || sessions.length === 0) {
    return { nextTask: '', fromSession: null };
  }
  const sorted = [...sessions].sort(compareSessionsDesc);
  const latest = sorted[0];
  return {
    nextTask: latest && latest.nextTask ? latest.nextTask : '',
    fromSession: latest || null
  };
}

/**
 * 场次按练习日期与发生时间倒序排列（较新日期在前；同日按 startedAt / createdAt 倒序）
 */
export function compareSessionsDesc(a, b) {
  if (a.localDate !== b.localDate) {
    return b.localDate.localeCompare(a.localDate);
  }
  const timeA = a.startedAt || a.createdAt || 0;
  const timeB = b.startedAt || b.createdAt || 0;
  if (timeA !== timeB) {
    return timeB - timeA;
  }
  return (b.updatedAt || 0) - (a.updatedAt || 0);
}

/**
 * 从原始场次表与明细表全量重算累计统计、每日汇总与每曲统计
 * （草稿绝不传入此处，不参与累计统计；曲目改名或归档后仍按 pieceId 完整关联历史）
 *
 * @param {Object} params
 * @param {import('./models.js').PracticeSession[]} params.sessions
 * @param {import('./models.js').SessionDetail[]} params.details
 * @param {import('./models.js').PracticeItem[]} params.items
 * @param {import('./models.js').Category[]} params.categories
 */
export function computeStatistics({ sessions = [], details = [], items = [], categories = [] }) {
  const validSessionMap = new Map();
  for (const s of sessions) {
    validSessionMap.set(s.id, s);
  }

  // 1. 累计练琴天数、总场次、总有效时长
  const uniqueDates = new Set();
  let totalEffectiveSeconds = 0;
  /** @type {Object.<string, {date: string, sessionCount: number, effectiveSeconds: number, sessions: Object[]}>} */
  const byDateMap = {};

  const sortedSessions = [...sessions].sort(compareSessionsDesc);

  for (const s of sortedSessions) {
    uniqueDates.add(s.localDate);
    const sec = Math.max(0, Number(s.effectiveSeconds) || 0);
    totalEffectiveSeconds += sec;

    if (!byDateMap[s.localDate]) {
      byDateMap[s.localDate] = {
        date: s.localDate,
        sessionCount: 0,
        effectiveSeconds: 0,
        sessions: []
      };
    }
    byDateMap[s.localDate].sessionCount += 1;
    byDateMap[s.localDate].effectiveSeconds += sec;
    byDateMap[s.localDate].sessions.push(s);
  }

  // 2. 按场次分组明细
  /** @type {Object.<string, import('./models.js').SessionDetail[]>} */
  const detailsBySession = {};
  for (const d of details) {
    if (!validSessionMap.has(d.sessionId)) continue;
    if (!detailsBySession[d.sessionId]) {
      detailsBySession[d.sessionId] = [];
    }
    detailsBySession[d.sessionId].push(d);
  }

  // 3. 每首曲目统计（按 pieceId 聚合，同一场重复练同曲只计 1 次，区分有时长次数与总次数，含估算标记）
  const pieceMap = new Map();
  for (const item of items) {
    if (item.itemType === 'piece') {
      pieceMap.set(item.id, {
        pieceId: item.id,
        name: item.name,
        status: item.status,
        practiceCount: 0,
        timedOrEstimatedCount: 0,
        knownSeconds: 0,
        hasEstimated: false,
        hasUnfilled: false,
        lastPracticedDate: null
      });
    }
  }

  for (const [sessionId, sessDetails] of Object.entries(detailsBySession)) {
    const sess = validSessionMap.get(sessionId);
    // 同一场对同一 pieceId 去重合并（防止历史或多段明细导致同一场计多次）
    const perPieceInSession = new Map();
    for (const d of sessDetails) {
      if (!d.practiced || !d.pieceId) continue;
      if (!perPieceInSession.has(d.pieceId)) {
        perPieceInSession.set(d.pieceId, {
          hasDuration: false,
          seconds: 0,
          hasEstimated: false
        });
      }
      const agg = perPieceInSession.get(d.pieceId);
      if (d.allocatedSeconds !== null && d.allocatedSeconds !== undefined) {
        agg.hasDuration = true;
        agg.seconds += Math.max(0, Number(d.allocatedSeconds) || 0);
        if (d.durationSource === 'estimated') {
          agg.hasEstimated = true;
        }
      }
    }

    for (const [pieceId, agg] of perPieceInSession.entries()) {
      if (!pieceMap.has(pieceId)) {
        // 兜底：若某个历史曲目条目缺失，仍保留编号可查
        pieceMap.set(pieceId, {
          pieceId,
          name: `曲目 (${pieceId})`,
          status: 'archived',
          practiceCount: 0,
          timedOrEstimatedCount: 0,
          knownSeconds: 0,
          hasEstimated: false,
          hasUnfilled: false,
          lastPracticedDate: null
        });
      }
      const stat = pieceMap.get(pieceId);
      stat.practiceCount += 1;
      if (agg.hasDuration) {
        stat.timedOrEstimatedCount += 1;
        stat.knownSeconds += agg.seconds;
        if (agg.hasEstimated) stat.hasEstimated = true;
      } else {
        stat.hasUnfilled = true;
      }
      if (!stat.lastPracticedDate || sess.localDate > stat.lastPracticedDate) {
        stat.lastPracticedDate = sess.localDate;
      }
    }
  }

  const pieceStats = Array.from(pieceMap.values()).sort((a, b) => {
    // 在练曲目优先，其次按练习次数和已知时长降序
    if (a.status !== b.status) {
      return a.status === 'active' ? -1 : 1;
    }
    if (b.practiceCount !== a.practiceCount) {
      return b.practiceCount - a.practiceCount;
    }
    return b.knownSeconds - a.knownSeconds;
  });

  return {
    totalDays: uniqueDates.size,
    totalSessions: sessions.length,
    totalEffectiveSeconds,
    byDateMap,
    detailsBySession,
    pieceStats
  };
}

/**
 * 生成单首曲目的友好统计文案
 * 例如：
 * - 全部有时长且无估算：「练过 1 次 · 42 分钟」
 * - 全部有时长但含手填估算：「练过 1 次 · 约 20 分钟」
 * - 部分未填时长：「练过 5 次，3 次有时长，合计约 80 分钟」
 * - 只勾选无时长：「练过 1 次 · 时长未记」
 */
export function formatPieceStatSummary(stat) {
  if (!stat || stat.practiceCount === 0) {
    return '尚未记录练习';
  }
  const mins = Math.round(stat.knownSeconds / 60);
  const durText = stat.knownSeconds < 60 && stat.knownSeconds > 0
    ? `${stat.knownSeconds} 秒`
    : `${mins} 分钟`;

  if (stat.timedOrEstimatedCount === 0) {
    return `练过 ${stat.practiceCount} 次 · 时长未记`;
  }
  if (stat.timedOrEstimatedCount < stat.practiceCount) {
    return `练过 ${stat.practiceCount} 次，${stat.timedOrEstimatedCount} 次有时长，合计约 ${durText}`;
  }
  if (stat.hasEstimated) {
    return `练过 ${stat.practiceCount} 次 · 约 ${durText}`;
  }
  return `练过 ${stat.practiceCount} 次 · ${durText}`;
}

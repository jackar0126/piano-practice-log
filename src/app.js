/**
 * 练琴记录 V1 - 界面交互层 (Vue 3)
 *
 * 严格遵循《练琴记录_V1_开发交接.md》：
 * - 三个底部导航页：练琴（首页）、记录（日历 + 累计统计 + 曲目统计 + 查看/补录/修改）、我的（常驻曲目管理、自定义项目、CSV 分析导出、完整备份与恢复）
 * - 练琴页四个状态：
 *   1. 准备练琴 (idle)：顶部显示最近一场留下的「下次先练」（首次或上次没写时不展示旧任务，直接显示开始练琴和补录入口）；下方默认分类清单可随手加曲、也可直接点某项的「计时」直接开练或点大按钮「开始练琴」（只计总时长）。注意：不把上次的勾选复制到今天。
 *   2. 正在练琴 (running)：顶部醒目粘性面板保持总时长和当前项目可见；暂停和结束左右分开摆放，手指容易点到；点另一个项目的计时按钮立即切换分项计时，点当前正在计时的项目可停止分项回到只计总时长。
 *   3. 休息中 (paused)：明确显示「已暂停」、冻结的总时长/分项时长、以及本段已停住的时长；主按钮换成「继续」，旁边保留「结束」（无需先继续就能直接结束）；暂停时禁用项目计时按钮防止误触重新计时。
 *   4. 收琴 (finishing)：核对/可修正总时长；已计时的项目自动勾选并填入计时分钟，其他项目可补勾或补填分钟（留空代表时长未知，只弹一首/一项可一键「全部计入这项」）；分项合计超过总时长时明确提示修改后再存；选填「今天练了什么」「下次先练什么」（附真实填写示例提示且示例不入库）；连点保存幂等防重。
 */

import {
  createApp,
  ref,
  reactive,
  computed,
  onMounted,
  onUnmounted,
  watch
} from '../vendor/vue.esm-browser.prod.js';

import {
  getNow,
  setNowProvider,
  generateId,
  toLocalDateString,
  shiftLocalDate,
  formatTimeHM,
  formatClock,
  formatDurationCN,
  secondsToMinutesInput,
  parseMinutesInputToSeconds,
  buildTargetKey,
  parseTargetKey
} from './models.js';

import {
  loadAllData,
  saveDraft,
  saveItem,
  saveSetting,
  saveSessionWithDetails,
  deleteSessionById,
  replaceAllDataAtomically,
  resetToEmptyEnvironment
} from './db.js';

import {
  createDraft,
  toggleDraftQuickCheck,
  pauseDraft,
  resumeDraft,
  switchDraftSubItem,
  computeDraftMetrics,
  finishDraftToReview,
  buildValidatedSessionPayload,
  resolveLatestNextTask,
  compareSessionsDesc,
  computeStatistics,
  formatPieceStatSummary
} from './timerEngine.js';

import {
  generateAnalysisCsvFiles,
  buildFullBackupJson,
  validateBackupJson,
  triggerBrowserDownload
} from './exporter.js';

import {
  searchAndRankPieces
} from './pieceMatcher.js';

const app = createApp({
  setup() {
    // 全局核心响应式数据
    const isReady = ref(false);
    const activeTab = ref('practice'); // 'practice' | 'records' | 'mine'
    const nowTick = ref(getNow());

    const categories = ref([]);
    const items = ref([]);
    const sessions = ref([]);
    const details = ref([]);
    const draft = ref(null);
    const settings = ref({});

    // 全局轻提示与错误弹窗
    const toastMessage = ref('');
    let toastTimer = null;
    function showToast(msg, duration = 2600) {
      toastMessage.value = msg;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastMessage.value = '';
      }, duration);
    }

    // 防止连点保存锁
    const isSavingSession = ref(false);

    // 分类展开控制（基本功、视奏默认可折叠子项，曲目练习默认展开）
    const expandedCategories = reactive({
      basics: false,
      sight_reading: false,
      repertoire: true,
      free_play: false
    });

    // 首页临时选入本次可见列表的曲目 ID（保证列表默认只显示「上次练过的曲目 + 本次新选/新加的曲目」，不堆满整屏）
    const sessionSelectedPieceIds = ref([]);

    // 「+ 选曲」智能搜索与防重对话框状态
    const piecePickerModal = reactive({
      visible: false,
      context: 'home', // 'home' | 'review' | 'editor'
      query: '',
      multiMode: false,
      selectedIds: []
    });

    // 首页随手加曲 / 加子项输入框
    const quickPieceName = ref('');
    const quickSubItemInputs = reactive({
      basics: '',
      sight_reading: '',
      free_play: ''
    });

    // 收琴核对表单本地输入态（与 draft 双向同步落盘）
    const reviewForm = reactive({
      totalMinutesStr: '0',
      entries: {}, // targetKey -> { practiced: bool, minutesStr: string, timedSeconds: number|null, source: string }
      note: '',
      nextTask: '',
      errorMsg: ''
    });

    // 补录 / 修改历史场次弹窗状态
    const editorModal = reactive({
      visible: false,
      mode: 'create', // 'create' (补录) | 'edit' (修改已有场次)
      sessionId: '',
      source: 'manual',
      localDate: '',
      startedAt: null,
      endedAt: null,
      rawTimedSeconds: null,
      existingCreatedAt: null,
      totalMinutesStr: '',
      entries: {},
      note: '',
      nextTask: '',
      errorMsg: '',
      quickPieceName: ''
    });

    // 日历与记录页状态
    const currentCalendarMonth = ref(''); // 'YYYY-MM'
    const selectedCalendarDate = ref(''); // 'YYYY-MM-DD'

    // 我的页管理状态
    const mineNewPieceName = ref('');
    const mineSubCategory = ref('basics');
    const mineNewSubName = ref('');
    const showArchivedPieces = ref(false);
    const showArchivedSubItems = ref(false);
    const renamingItem = reactive({
      id: '',
      name: ''
    });

    // 备份恢复确认弹窗
    const restoreModal = reactive({
      visible: false,
      summary: null,
      parsedData: null,
      fileName: ''
    });
    const backupErrorMsg = ref('');

    // 定时器每秒刷新时钟（锁屏唤醒或 visibilitychange 时立即对齐真实时间戳）
    let clockInterval = null;

    function syncClockNow() {
      nowTick.value = getNow();
    }

    async function reloadFromDb() {
      const loaded = await loadAllData();
      categories.value = loaded.categories;
      items.value = loaded.items;
      sessions.value = loaded.sessions;
      details.value = loaded.details;
      draft.value = loaded.draft;
      settings.value = loaded.settings || {};

      if (draft.value && draft.value.status === 'finishing') {
        hydrateReviewFormFromDraft(draft.value);
      }

      const today = toLocalDateString(getNow());
      if (!selectedCalendarDate.value) {
        selectedCalendarDate.value = today;
      }
      if (!currentCalendarMonth.value) {
        currentCalendarMonth.value = today.slice(0, 7);
      }
    }

    onMounted(async () => {
      await reloadFromDb();
      isReady.value = true;

      clockInterval = setInterval(() => {
        nowTick.value = getNow();
      }, 1000);

      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          syncClockNow();
        }
      });
      window.addEventListener('focus', syncClockNow);
    });

    onUnmounted(() => {
      if (clockInterval) clearInterval(clockInterval);
    });

    // ==================== 计算属性：分类、项目与曲目 ====================

    const activePieces = computed(() =>
      items.value.filter((i) => i.itemType === 'piece' && i.status === 'active')
    );

    const archivedPieces = computed(() =>
      items.value.filter((i) => i.itemType === 'piece' && i.status === 'archived')
    );

    const allPieces = computed(() =>
      items.value.filter((i) => i.itemType === 'piece')
    );

    /**
     * 计算「最近一次练过哪些曲目」的 ID 集合：
     * 按练习时间倒序找到最近一场包含已练曲目的记录，提取那一场弹过的 pieceId。
     */
    const lastPracticedPieceIds = computed(() => {
      const sorted = [...sessions.value].sort(compareSessionsDesc);
      for (const sess of sorted) {
        const sessDetails = details.value.filter(
          (d) => d.sessionId === sess.id && d.practiced && d.pieceId
        );
        if (sessDetails.length > 0) {
          return new Set(sessDetails.map((d) => d.pieceId));
        }
      }
      return new Set();
    });

    /**
     * 首页（准备练琴 / 计时中 / 暂停中）默认展示的精简曲目列表：
     * 1. 上一次练过的在练曲目
     * 2. 本场已计时、已勾选或通过「+ 选曲」刚刚选入/新建的曲目
     * 3. 若用户还未产生过任何曲目练习历史（首次使用刚加曲），若总在练曲目 <= 3 首则直接展示，方便直接开练
     */
    const visibleHomePieces = computed(() => {
      const showIds = new Set();

      for (const pid of lastPracticedPieceIds.value) {
        showIds.add(pid);
      }
      for (const pid of sessionSelectedPieceIds.value) {
        showIds.add(pid);
      }

      if (draft.value) {
        if (draft.value.activeTargetKey && draft.value.activeTargetKey.startsWith('piece:')) {
          showIds.add(draft.value.activeTargetKey.slice('piece:'.length));
        }
        for (const k of draft.value.checkedKeysDuringRun || []) {
          if (k.startsWith('piece:')) showIds.add(k.slice('piece:'.length));
        }
        for (const sub of draft.value.subSegments || []) {
          if (sub.pieceId) showIds.add(sub.pieceId);
        }
      }

      // 首次使用尚无任何曲目练习历史时，若在练曲目不超过 3 首则默认可见
      if (showIds.size === 0 && lastPracticedPieceIds.value.size === 0 && activePieces.value.length <= 3) {
        for (const p of activePieces.value) {
          showIds.add(p.id);
        }
      }

      return activePieces.value.filter((p) => showIds.has(p.id));
    });

    /**
     * 收琴页默认展示的精简曲目列表（不把几十首都铺满屏幕）：
     * 只展示：上次弹过的在练曲目 + 本场已勾选/已计时曲目 + 本次通过「+ 选曲」选入的曲目
     */
    const visibleReviewPieces = computed(() => {
      const showIds = new Set();
      for (const pid of lastPracticedPieceIds.value) {
        showIds.add(pid);
      }
      for (const pid of sessionSelectedPieceIds.value) {
        showIds.add(pid);
      }
      for (const [k, entry] of Object.entries(reviewForm.entries || {})) {
        if (k.startsWith('piece:') && entry && (entry.practiced || entry.minutesStr !== '' || entry.timedSeconds)) {
          showIds.add(k.slice('piece:'.length));
        }
      }
      if (showIds.size === 0 && lastPracticedPieceIds.value.size === 0 && activePieces.value.length <= 3) {
        for (const p of activePieces.value) {
          showIds.add(p.id);
        }
      }
      return items.value.filter(
        (i) =>
          i.itemType === 'piece' &&
          reviewForm.entries[buildTargetKey({ categoryId: 'repertoire', pieceId: i.id })] &&
          (showIds.has(i.id) && (i.status === 'active' || reviewForm.entries[buildTargetKey({ categoryId: 'repertoire', pieceId: i.id })].practiced))
      );
    });

    /**
     * 补录/修改弹窗中默认展示的精简曲目列表
     */
    const visibleEditorPieces = computed(() => {
      const showIds = new Set();
      for (const pid of lastPracticedPieceIds.value) {
        showIds.add(pid);
      }
      for (const pid of sessionSelectedPieceIds.value) {
        showIds.add(pid);
      }
      for (const [k, entry] of Object.entries(editorModal.entries || {})) {
        if (k.startsWith('piece:') && entry && (entry.practiced || entry.minutesStr !== '')) {
          showIds.add(k.slice('piece:'.length));
        }
      }
      if (showIds.size === 0 && lastPracticedPieceIds.value.size === 0 && activePieces.value.length <= 3) {
        for (const p of activePieces.value) {
          showIds.add(p.id);
        }
      }
      return items.value.filter(
        (i) =>
          i.itemType === 'piece' &&
          editorModal.entries[buildTargetKey({ categoryId: 'repertoire', pieceId: i.id })] &&
          (showIds.has(i.id) && (i.status === 'active' || editorModal.entries[buildTargetKey({ categoryId: 'repertoire', pieceId: i.id })].practiced))
      );
    });

    /**
     * 「+ 选曲」对话框实时搜索与相似匹配计算结果
     */
    const piecePickerSearchState = computed(() => {
      const q = String(piecePickerModal.query || '').trim();
      if (!q) {
        const ranked = searchAndRankPieces('', allPieces.value, lastPracticedPieceIds.value);
        return {
          query: '',
          hasExactSameName: false,
          matches: ranked
        };
      }
      return searchAndRankPieces(q, allPieces.value, lastPracticedPieceIds.value);
    });

    function getActiveSubItemsByCategory(catId) {
      return items.value.filter(
        (i) => i.itemType === 'subitem' && i.categoryId === catId && i.status === 'active'
      );
    }

    function getAllSubItemsByCategory(catId, includeArchived = false) {
      return items.value.filter(
        (i) =>
          i.itemType === 'subitem' &&
          i.categoryId === catId &&
          (includeArchived || i.status === 'active')
      );
    }

    function getTargetDisplayName(targetKey) {
      if (!targetKey) return '未指定具体分项（仅计总时长）';
      const parsed = parseTargetKey(targetKey, items.value);
      if (parsed.pieceId) {
        const p = items.value.find((i) => i.id === parsed.pieceId);
        return p ? `曲目：${p.name}` : '曲目练习';
      }
      if (parsed.itemId) {
        const sub = items.value.find((i) => i.id === parsed.itemId);
        const cat = categories.value.find((c) => c.id === parsed.categoryId);
        return sub ? `${cat ? cat.name + ' · ' : ''}${sub.name}` : '自定义项目';
      }
      const cat = categories.value.find((c) => c.id === parsed.categoryId);
      return cat ? cat.name : '练习分类';
    }

    // ==================== 计算属性：首页上次任务与实时计时指标 ====================

    const latestTaskInfo = computed(() => resolveLatestNextTask(sessions.value));

    const practiceStage = computed(() => {
      if (!draft.value) return 'idle';
      return draft.value.status; // 'running' | 'paused' | 'finishing'
    });

    const liveMetrics = computed(() => {
      return computeDraftMetrics(draft.value, nowTick.value);
    });

    function isTargetCheckedDuringRun(targetKey) {
      if (!draft.value) return false;
      const set = new Set(draft.value.checkedKeysDuringRun || []);
      const sec = liveMetrics.value.subItemSecondsMap[targetKey] || 0;
      return set.has(targetKey) || sec > 0;
    }

    // ==================== 核心操作：第一轮 + 第二轮 计时与收琴 ====================

    async function handleStartPractice(initialTargetKey = null) {
      if (draft.value) {
        // 已有未结束草稿时先恢复，绝不并行开启第二场
        showToast('已为您恢复未结束的练琴记录');
        return;
      }
      const now = getNow();
      nowTick.value = now;
      const newDraft = createDraft(now, initialTargetKey, items.value);
      draft.value = newDraft;
      await saveDraft(newDraft);
    }

    async function handlePausePractice() {
      if (!draft.value || draft.value.status !== 'running') return;
      const now = getNow();
      nowTick.value = now;
      const next = pauseDraft(draft.value, now);
      draft.value = next;
      await saveDraft(next);
    }

    async function handleResumePractice() {
      if (!draft.value || draft.value.status !== 'paused') return;
      const now = getNow();
      nowTick.value = now;
      const next = resumeDraft(draft.value, now, items.value);
      draft.value = next;
      await saveDraft(next);
    }

    async function handleSwitchOrStartSubTimer(targetKey) {
      // 若还在准备练琴首页，点击某项旁的「计时」可直接开练并给该项计时！
      if (!draft.value) {
        await handleStartPractice(targetKey);
        return;
      }
      // 暂停中严格禁止误触项目重新计时
      if (draft.value.status === 'paused') {
        showToast('当前已暂停，请先点「继续」再切换计时项目');
        return;
      }
      if (draft.value.status !== 'running') return;

      const now = getNow();
      nowTick.value = now;
      const next = switchDraftSubItem(draft.value, targetKey, now, items.value);
      draft.value = next;
      await saveDraft(next);
    }

    async function handleQuickCheckInPractice(targetKey) {
      if (!draft.value) {
        // 准备练琴页不预选勾选框，若用户在未开始时点勾选，温和提示先点「开始练琴」或「补录」
        showToast('请点「开始练琴」开始本场记录，或点右上角「补录」');
        return;
      }
      if (draft.value.status === 'finishing') return;
      const next = toggleDraftQuickCheck(draft.value, targetKey);
      draft.value = next;
      await saveDraft(next);
    }

    function buildEmptyEntriesTemplate(existingEntries = {}, includeReferencedIds = new Set()) {
      const map = {};
      // 1. 四个分类整类入口（曲目练习通过具体曲目勾选，但若用户没加曲目也保留曲目整类可选或按曲目列）
      for (const cat of categories.value) {
        if (cat.id !== 'repertoire') {
          const key = buildTargetKey({ categoryId: cat.id });
          const prev = existingEntries[key];
          map[key] = {
            practiced: prev ? Boolean(prev.practiced) : false,
            minutesStr: prev && prev.seconds !== null && prev.seconds !== undefined
              ? secondsToMinutesInput(prev.seconds)
              : '',
            timedSeconds: prev && prev.timedSeconds !== undefined ? prev.timedSeconds : null,
            source: prev && prev.source ? prev.source : 'unfilled'
          };
        }
        // 该分类下的自定义子项（在练 + 本场已关联的归档子项）
        for (const sub of items.value.filter((i) => i.itemType === 'subitem' && i.categoryId === cat.id)) {
          if (sub.status !== 'active' && !includeReferencedIds.has(sub.id)) continue;
          const subKey = buildTargetKey({ categoryId: cat.id, itemId: sub.id });
          const prevSub = existingEntries[subKey];
          map[subKey] = {
            practiced: prevSub ? Boolean(prevSub.practiced) : false,
            minutesStr: prevSub && prevSub.seconds !== null && prevSub.seconds !== undefined
              ? secondsToMinutesInput(prevSub.seconds)
              : '',
            timedSeconds: prevSub && prevSub.timedSeconds !== undefined ? prevSub.timedSeconds : null,
            source: prevSub && prevSub.source ? prevSub.source : 'unfilled'
          };
        }
      }

      // 2. 常驻曲目（在练 + 本场已关联的归档曲目）
      for (const piece of items.value.filter((i) => i.itemType === 'piece')) {
        if (piece.status !== 'active' && !includeReferencedIds.has(piece.id)) continue;
        const pKey = buildTargetKey({ categoryId: 'repertoire', pieceId: piece.id });
        const prevP = existingEntries[pKey];
        map[pKey] = {
          practiced: prevP ? Boolean(prevP.practiced) : false,
          minutesStr: prevP && prevP.seconds !== null && prevP.seconds !== undefined
            ? secondsToMinutesInput(prevP.seconds)
            : '',
          timedSeconds: prevP && prevP.timedSeconds !== undefined ? prevP.timedSeconds : null,
          source: prevP && prevP.source ? prevP.source : 'unfilled'
        };
      }

      return map;
    }

    function hydrateReviewFormFromDraft(finishingDraft) {
      const referencedIds = new Set();
      for (const key of Object.keys(finishingDraft.reviewEntries || {})) {
        const parsed = parseTargetKey(key, items.value);
        if (parsed.itemId) referencedIds.add(parsed.itemId);
        if (parsed.pieceId) referencedIds.add(parsed.pieceId);
      }

      const totalSec =
        finishingDraft.manualTotalSeconds !== null && finishingDraft.manualTotalSeconds !== undefined
          ? finishingDraft.manualTotalSeconds
          : computeDraftMetrics(finishingDraft, finishingDraft.endedAt || getNow()).totalEffectiveSeconds;

      reviewForm.totalMinutesStr = secondsToMinutesInput(totalSec);
      reviewForm.entries = buildEmptyEntriesTemplate(finishingDraft.reviewEntries || {}, referencedIds);
      reviewForm.note = finishingDraft.note || '';
      reviewForm.nextTask = finishingDraft.nextTask || '';
      reviewForm.errorMsg = '';
    }

    async function handleFinishPractice() {
      if (!draft.value) return;
      const now = getNow();
      nowTick.value = now;
      const next = finishDraftToReview(draft.value, now);
      draft.value = next;
      hydrateReviewFormFromDraft(next);
      await saveDraft(next);
    }

    // 收琴阶段修改表单时同步保存进草稿，刷新/锁屏不丢未提交总结
    async function persistReviewDraftSnapshot() {
      if (!draft.value || draft.value.status !== 'finishing') return;
      const parsedTotal = parseMinutesInputToSeconds(reviewForm.totalMinutesStr);
      const nextEntries = {};
      for (const [k, uiEntry] of Object.entries(reviewForm.entries)) {
        if (!uiEntry.practiced && !uiEntry.minutesStr) continue;
        const sec = parseMinutesInputToSeconds(uiEntry.minutesStr);
        nextEntries[k] = {
          practiced: Boolean(uiEntry.practiced),
          seconds: Number.isFinite(sec) ? sec : null,
          timedSeconds: uiEntry.timedSeconds,
          source: uiEntry.source
        };
      }
      draft.value.manualTotalSeconds = Number.isFinite(parsedTotal) && parsedTotal !== null ? parsedTotal : 0;
      draft.value.reviewEntries = nextEntries;
      draft.value.note = reviewForm.note;
      draft.value.nextTask = reviewForm.nextTask;
      await saveDraft(draft.value);
    }

    // 收琴或编辑器内当用户输入了某项分钟数，自动勾选该项
    function onEntryMinutesInput(entriesObj, targetKey, isReview = false) {
      const entry = entriesObj[targetKey];
      if (!entry) return;
      if (String(entry.minutesStr).trim() !== '') {
        entry.practiced = true;
        // 一旦用户手动编辑了分钟数，判断它是否还等于原始计时秒数
        const newSec = parseMinutesInputToSeconds(entry.minutesStr);
        if (
          entry.timedSeconds !== null &&
          entry.timedSeconds !== undefined &&
          Number.isFinite(newSec) &&
          newSec !== null &&
          Math.abs(newSec - entry.timedSeconds) <= 2
        ) {
          entry.source = 'timed';
        } else {
          entry.source = 'estimated';
        }
      } else {
        entry.source = 'unfilled';
      }
      if (isReview) {
        persistReviewDraftSnapshot();
      }
    }

    function onEntryCheckChange(entriesObj, targetKey, isReview = false) {
      const entry = entriesObj[targetKey];
      if (!entry) return;
      if (!entry.practiced) {
        // 取消勾选时保留原输入清空，避免误算进合计
        entry.minutesStr = '';
      }
      if (isReview) {
        persistReviewDraftSnapshot();
      }
    }

    // 「全部计入这首 / 这项」快捷按钮（当只勾了一项或想把整场总时长一键填入某项时非常顺手）
    function fillAllTotalIntoTarget(entriesObj, totalMinutesStr, targetKey, isReview = false) {
      const entry = entriesObj[targetKey];
      if (!entry) return;
      entry.practiced = true;
      entry.minutesStr = String(totalMinutesStr || '0').trim() || '0';
      const newSec = parseMinutesInputToSeconds(entry.minutesStr);
      if (
        entry.timedSeconds !== null &&
        entry.timedSeconds !== undefined &&
        Number.isFinite(newSec) &&
        newSec !== null &&
        Math.abs(newSec - entry.timedSeconds) <= 2
      ) {
        entry.source = 'timed';
      } else {
        entry.source = 'estimated';
      }
      if (isReview) {
        persistReviewDraftSnapshot();
      }
    }

    // 计算某组表单当前已勾选项目列表与已分配/未细分时长提示
    function summarizeFormAllocation(totalMinutesStr, entriesObj) {
      const totalSecRaw = parseMinutesInputToSeconds(totalMinutesStr);
      const totalSec = Number.isFinite(totalSecRaw) && totalSecRaw !== null ? totalSecRaw : 0;
      let allocatedSec = 0;
      const checkedKeys = [];
      let hasInvalid = totalSecRaw === null || Number.isNaN(totalSecRaw);

      for (const [k, entry] of Object.entries(entriesObj || {})) {
        if (!entry || !entry.practiced) continue;
        checkedKeys.push(k);
        const sec = parseMinutesInputToSeconds(entry.minutesStr);
        if (Number.isNaN(sec)) {
          hasInvalid = true;
        } else if (sec !== null) {
          allocatedSec += sec;
        }
      }

      return {
        totalSec,
        allocatedSec,
        unallocatedSec: Math.max(0, totalSec - allocatedSec),
        isOverAllocated: allocatedSec > totalSec,
        overSeconds: Math.max(0, allocatedSec - totalSec),
        checkedKeys,
        hasInvalid
      };
    }

    const reviewAllocationSummary = computed(() =>
      summarizeFormAllocation(reviewForm.totalMinutesStr, reviewForm.entries)
    );

    const editorAllocationSummary = computed(() =>
      summarizeFormAllocation(editorModal.totalMinutesStr, editorModal.entries)
    );

    // 提交保存实时收琴记录
    async function handleSaveReviewSession() {
      if (!draft.value || draft.value.status !== 'finishing') return;
      if (isSavingSession.value) return; // 防连点并发

      reviewForm.errorMsg = '';
      const totalSec = parseMinutesInputToSeconds(reviewForm.totalMinutesStr);
      if (totalSec === null || Number.isNaN(totalSec) || totalSec < 0) {
        reviewForm.errorMsg = '请填写有效的总时长（分钟，不小于 0）。';
        return;
      }

      const entriesPayload = {};
      for (const [k, uiEntry] of Object.entries(reviewForm.entries)) {
        if (!uiEntry.practiced) continue;
        const sec = parseMinutesInputToSeconds(uiEntry.minutesStr);
        if (Number.isNaN(sec)) {
          reviewForm.errorMsg = `「${getTargetDisplayName(k)}」的分钟数格式不正确。`;
          return;
        }
        entriesPayload[k] = {
          practiced: true,
          seconds: sec,
          timedSeconds: uiEntry.timedSeconds,
          source: uiEntry.source
        };
      }

      const rawMetrics = computeDraftMetrics(draft.value, draft.value.endedAt || getNow());
      const now = getNow();

      const validation = buildValidatedSessionPayload({
        sessionId: draft.value.sessionId,
        localDate: draft.value.localDate,
        startedAt: draft.value.startedAt,
        endedAt: draft.value.endedAt || now,
        effectiveSeconds: totalSec,
        rawTimedSeconds: rawMetrics.totalEffectiveSeconds,
        source: 'timed',
        note: reviewForm.note,
        nextTask: reviewForm.nextTask,
        entriesMap: entriesPayload,
        items: items.value,
        nowMs: now
      });

      if (!validation.ok) {
        reviewForm.errorMsg = validation.error;
        return;
      }

      isSavingSession.value = true;
      try {
        await saveSessionWithDetails(validation.session, validation.details, {
          clearDraft: true
        });
        sessionSelectedPieceIds.value = [];
        await reloadFromDb();
        selectedCalendarDate.value = validation.session.localDate;
        currentCalendarMonth.value = validation.session.localDate.slice(0, 7);
        showToast('本次练琴记录已保存');
      } finally {
        isSavingSession.value = false;
      }
    }

    async function handleDiscardDraft() {
      if (!draft.value) return;
      if (!window.confirm('确定要放弃当前未保存的本次练琴草稿吗？放弃后无法恢复。')) {
        return;
      }
      await saveDraft(null);
      draft.value = null;
      sessionSelectedPieceIds.value = [];
      showToast('已放弃未保存草稿');
    }

    // ==================== 自定义项目与常驻曲目管理 ====================

    async function addNewPiece(rawName, alsoSyncToForms = true) {
      const name = String(rawName || '').trim();
      if (!name) return null;

      // 检查是否已有同名曲目
      const existing = items.value.find(
        (i) => i.itemType === 'piece' && i.name.toLowerCase() === name.toLowerCase()
      );
      if (existing) {
        if (existing.status === 'archived') {
          existing.status = 'active';
          existing.updatedAt = getNow();
          await saveItem(existing);
          await reloadFromDb();
          showToast(`曲目「${existing.name}」已从归档恢复到在练清单`);
          if (alsoSyncToForms) ensureItemKeyInActiveForms(buildTargetKey({ categoryId: 'repertoire', pieceId: existing.id }));
          return existing;
        }
        showToast(`曲目「${existing.name}」已在清单中`);
        return existing;
      }

      const now = getNow();
      const newPiece = {
        id: generateId('piece'),
        name,
        categoryId: 'repertoire',
        itemType: 'piece',
        status: 'active',
        createdAt: now,
        updatedAt: now
      };
      await saveItem(newPiece);
      items.value.push(newPiece);

      const pKey = buildTargetKey({ categoryId: 'repertoire', pieceId: newPiece.id });
      if (alsoSyncToForms) {
        ensureItemKeyInActiveForms(pKey);
      }
      addPieceToSessionVisibleList(newPiece.id);
      showToast(`已添加曲目「${name}」`);
      return newPiece;
    }

    function ensureItemKeyInActiveForms(targetKey) {
      if (draft.value && draft.value.status === 'finishing' && !reviewForm.entries[targetKey]) {
        reviewForm.entries[targetKey] = {
          practiced: false,
          minutesStr: '',
          timedSeconds: null,
          source: 'unfilled'
        };
      }
      if (editorModal.visible && !editorModal.entries[targetKey]) {
        editorModal.entries[targetKey] = {
          practiced: false,
          minutesStr: '',
          timedSeconds: null,
          source: 'unfilled'
        };
      }
    }

    function addPieceToSessionVisibleList(pieceId) {
      if (!pieceId) return;
      if (!sessionSelectedPieceIds.value.includes(pieceId)) {
        sessionSelectedPieceIds.value.push(pieceId);
      }
    }

    /**
     * 打开「选择曲目 / + 选曲」搜索防重对话框
     * @param {'home' | 'review' | 'editor'} context
     */
    function openPiecePickerModal(context = 'home') {
      piecePickerModal.context = context;
      piecePickerModal.query = '';
      piecePickerModal.multiMode = false;
      piecePickerModal.selectedIds = [];
      piecePickerModal.visible = true;
    }

    function closePiecePickerModal() {
      piecePickerModal.visible = false;
    }

    function clearPiecePickerQuery() {
      piecePickerModal.query = '';
    }

    function togglePiecePickerMultiMode() {
      piecePickerModal.multiMode = !piecePickerModal.multiMode;
      piecePickerModal.selectedIds = [];
    }

    function togglePieceInMultiSelect(pieceId) {
      const idx = piecePickerModal.selectedIds.indexOf(pieceId);
      if (idx === -1) {
        piecePickerModal.selectedIds.push(pieceId);
      } else {
        piecePickerModal.selectedIds.splice(idx, 1);
      }
    }

    /**
     * 将选中的某首已有曲目应用到当前上下文（若已归档则自动恢复为在练，且保留原编号与全部历史）
     */
    async function applyPickedPiece(piece) {
      if (!piece) return;
      if (piece.status === 'archived') {
        const restored = {
          ...piece,
          status: 'active',
          updatedAt: getNow()
        };
        await saveItem(restored);
        const idx = items.value.findIndex((i) => i.id === piece.id);
        if (idx !== -1) items.value[idx] = restored;
      }

      const key = buildTargetKey({ categoryId: 'repertoire', pieceId: piece.id });
      ensureItemKeyInActiveForms(key);
      addPieceToSessionVisibleList(piece.id);

      if (piecePickerModal.context === 'review' && reviewForm.entries[key]) {
        reviewForm.entries[key].practiced = true;
        await persistReviewDraftSnapshot();
      } else if (piecePickerModal.context === 'editor' && editorModal.entries[key]) {
        editorModal.entries[key].practiced = true;
      } else if (piecePickerModal.context === 'home' && draft.value && draft.value.status !== 'finishing') {
        // 正在计时或暂停中选入一首曲目时，顺手帮用户勾上本场已练标记
        if (!(draft.value.checkedKeysDuringRun || []).includes(key)) {
          draft.value = toggleDraftQuickCheck(draft.value, key);
          await saveDraft(draft.value);
        }
      }
    }

    async function handlePickSinglePiece(piece) {
      if (piecePickerModal.multiMode) {
        togglePieceInMultiSelect(piece.id);
        return;
      }
      await applyPickedPiece(piece);
      piecePickerModal.visible = false;
      showToast(`已选用「${piece.name}」`);
    }

    async function handleConfirmMultiPickPieces() {
      const chosen = allPieces.value.filter((p) => piecePickerModal.selectedIds.includes(p.id));
      for (const p of chosen) {
        await applyPickedPiece(p);
      }
      piecePickerModal.visible = false;
      if (chosen.length > 0) {
        showToast(`已选用 ${chosen.length} 首曲目`);
      }
    }

    /**
     * 在选曲弹窗中确认「+ 新建此曲」
     * （用户已经看到了下方可能列出的相似曲目，仍明确点击新建时创建新曲并自动选入）
     */
    async function handleCreatePieceFromPicker() {
      const raw = String(piecePickerModal.query || '').trim();
      if (!raw) return;
      const created = await addNewPiece(raw, true);
      if (created) {
        await applyPickedPiece(created);
        piecePickerModal.visible = false;
      }
    }

    // 「我的」页面新增曲目时，先检查是否存在高度相似曲目（如 车尔尼599第25 vs 599练习曲25）提醒防重
    const mineSimilarMatches = computed(() => {
      const q = String(mineNewPieceName.value || '').trim();
      if (!q) return [];
      const res = searchAndRankPieces(q, allPieces.value, lastPracticedPieceIds.value);
      return res.matches.filter((m) => m.score >= 78);
    });

    async function handleQuickAddPieceOnHome(autoCheckInForm = false) {
      const piece = await addNewPiece(quickPieceName.value);
      quickPieceName.value = '';
      if (piece && autoCheckInForm && draft.value && draft.value.status === 'finishing') {
        const key = buildTargetKey({ categoryId: 'repertoire', pieceId: piece.id });
        if (reviewForm.entries[key]) {
          reviewForm.entries[key].practiced = true;
          persistReviewDraftSnapshot();
        }
      }
    }

    async function handleQuickAddPieceInEditor() {
      const piece = await addNewPiece(editorModal.quickPieceName);
      editorModal.quickPieceName = '';
      if (piece && editorModal.visible) {
        const key = buildTargetKey({ categoryId: 'repertoire', pieceId: piece.id });
        if (editorModal.entries[key]) {
          editorModal.entries[key].practiced = true;
        }
      }
    }

    async function addNewSubItem(categoryId, rawName) {
      const name = String(rawName || '').trim();
      if (!name) return null;

      const existing = items.value.find(
        (i) =>
          i.itemType === 'subitem' &&
          i.categoryId === categoryId &&
          i.name.toLowerCase() === name.toLowerCase()
      );
      if (existing) {
        if (existing.status === 'archived') {
          existing.status = 'active';
          existing.updatedAt = getNow();
          await saveItem(existing);
          await reloadFromDb();
          ensureItemKeyInActiveForms(buildTargetKey({ categoryId, itemId: existing.id }));
          showToast(`项目「${existing.name}」已恢复`);
          return existing;
        }
        showToast(`项目「${existing.name}」已存在`);
        return existing;
      }

      const now = getNow();
      const newSub = {
        id: generateId('item'),
        name,
        categoryId,
        itemType: 'subitem',
        status: 'active',
        createdAt: now,
        updatedAt: now
      };
      await saveItem(newSub);
      items.value.push(newSub);
      ensureItemKeyInActiveForms(buildTargetKey({ categoryId, itemId: newSub.id }));
      showToast(`已添加项目「${name}」`);
      return newSub;
    }

    async function handleQuickAddSubItem(categoryId) {
      const val = quickSubItemInputs[categoryId];
      const sub = await addNewSubItem(categoryId, val);
      quickSubItemInputs[categoryId] = '';
      if (sub) {
        expandedCategories[categoryId] = true;
      }
    }

    async function handleMineAddPiece() {
      await addNewPiece(mineNewPieceName.value);
      mineNewPieceName.value = '';
    }

    async function handleMineAddSubItem() {
      await addNewSubItem(mineSubCategory.value, mineNewSubName.value);
      mineNewSubName.value = '';
    }

    function startRenameItem(item) {
      renamingItem.id = item.id;
      renamingItem.name = item.name;
    }

    function cancelRenameItem() {
      renamingItem.id = '';
      renamingItem.name = '';
    }

    async function confirmRenameItem(item) {
      const nextName = String(renamingItem.name || '').trim();
      if (!nextName) {
        showToast('名称不能为空');
        return;
      }
      // 保持稳定编号 id 不变，仅更新名称，所有历史按编号自动显示新名称
      const updated = {
        ...item,
        name: nextName,
        updatedAt: getNow()
      };
      await saveItem(updated);
      const idx = items.value.findIndex((i) => i.id === item.id);
      if (idx !== -1) items.value[idx] = updated;
      cancelRenameItem();
      showToast('已修改名称（历史记录已自动同步关联）');
    }

    async function toggleArchiveItem(item) {
      const nextStatus = item.status === 'active' ? 'archived' : 'active';
      const updated = {
        ...item,
        status: nextStatus,
        updatedAt: getNow()
      };
      await saveItem(updated);
      const idx = items.value.findIndex((i) => i.id === item.id);
      if (idx !== -1) items.value[idx] = updated;
      showToast(nextStatus === 'archived' ? `已归档「${item.name}」（历史记录完整保留）` : `已恢复「${item.name}」到常驻清单`);
    }

    // ==================== 补录与修改历史场次弹窗 ====================

    function openManualEntryModal(defaultDate = null) {
      const today = toLocalDateString(getNow());
      const targetDate = defaultDate || today;

      editorModal.mode = 'create';
      // 预生成固定场次编号：即便用户连点两次保存，也只会幂等覆盖同一条场次，绝不重复新增！
      editorModal.sessionId = generateId('sess');
      editorModal.source = 'manual';
      editorModal.localDate = targetDate;
      editorModal.startedAt = null;
      editorModal.endedAt = null;
      editorModal.rawTimedSeconds = null;
      editorModal.existingCreatedAt = null;
      editorModal.totalMinutesStr = '';
      editorModal.entries = buildEmptyEntriesTemplate({}, new Set());
      editorModal.note = '';
      editorModal.nextTask = '';
      editorModal.errorMsg = '';
      editorModal.quickPieceName = '';
      editorModal.visible = true;
    }

    function openEditSessionModal(session) {
      const sessDetails = details.value.filter((d) => d.sessionId === session.id);
      const existingEntries = {};
      const referencedIds = new Set();

      for (const d of sessDetails) {
        if (d.itemId) referencedIds.add(d.itemId);
        if (d.pieceId) referencedIds.add(d.pieceId);
        const key = buildTargetKey({
          categoryId: d.categoryId,
          itemId: d.itemId,
          pieceId: d.pieceId
        });
        existingEntries[key] = {
          practiced: Boolean(d.practiced),
          seconds: d.allocatedSeconds,
          timedSeconds: d.durationSource === 'timed' ? d.allocatedSeconds : null,
          source: d.durationSource || 'unfilled'
        };
      }

      editorModal.mode = 'edit';
      editorModal.sessionId = session.id;
      editorModal.source = session.source || 'manual';
      editorModal.localDate = session.localDate;
      editorModal.startedAt = session.startedAt;
      editorModal.endedAt = session.endedAt;
      editorModal.rawTimedSeconds = session.rawTimedSeconds;
      editorModal.existingCreatedAt = session.createdAt;
      editorModal.totalMinutesStr = secondsToMinutesInput(session.effectiveSeconds);
      editorModal.entries = buildEmptyEntriesTemplate(existingEntries, referencedIds);
      editorModal.note = session.note || '';
      editorModal.nextTask = session.nextTask || '';
      editorModal.errorMsg = '';
      editorModal.quickPieceName = '';
      editorModal.visible = true;
    }

    function closeEditorModal() {
      editorModal.visible = false;
    }

    function setEditorQuickDate(offsetDays) {
      const today = toLocalDateString(getNow());
      editorModal.localDate = shiftLocalDate(today, offsetDays);
    }

    async function handleSaveEditorModal() {
      if (isSavingSession.value) return; // 防连点锁
      editorModal.errorMsg = '';

      const totalSec = parseMinutesInputToSeconds(editorModal.totalMinutesStr);
      if (totalSec === null || Number.isNaN(totalSec) || totalSec <= 0) {
        editorModal.errorMsg = '请填写大于 0 的有效总时长（分钟）。';
        return;
      }

      const entriesPayload = {};
      for (const [k, uiEntry] of Object.entries(editorModal.entries)) {
        if (!uiEntry.practiced) continue;
        const sec = parseMinutesInputToSeconds(uiEntry.minutesStr);
        if (Number.isNaN(sec)) {
          editorModal.errorMsg = `「${getTargetDisplayName(k)}」的分钟数格式不正确。`;
          return;
        }
        entriesPayload[k] = {
          practiced: true,
          seconds: sec,
          timedSeconds: uiEntry.timedSeconds,
          source: uiEntry.source
        };
      }

      const now = getNow();
      const validation = buildValidatedSessionPayload({
        sessionId: editorModal.sessionId,
        localDate: editorModal.localDate,
        startedAt: editorModal.startedAt,
        endedAt: editorModal.endedAt,
        effectiveSeconds: totalSec,
        rawTimedSeconds: editorModal.rawTimedSeconds,
        source: editorModal.source,
        note: editorModal.note,
        nextTask: editorModal.nextTask,
        entriesMap: entriesPayload,
        items: items.value,
        nowMs: now,
        existingCreatedAt: editorModal.existingCreatedAt
      });

      if (!validation.ok) {
        editorModal.errorMsg = validation.error;
        return;
      }

      isSavingSession.value = true;
      try {
        await saveSessionWithDetails(validation.session, validation.details, {
          clearDraft: false
        });
        await reloadFromDb();
        selectedCalendarDate.value = validation.session.localDate;
        currentCalendarMonth.value = validation.session.localDate.slice(0, 7);
        editorModal.visible = false;
        showToast(editorModal.mode === 'create' ? '补录已保存' : '练习记录已更新');
      } finally {
        isSavingSession.value = false;
      }
    }

    async function handleDeleteSessionInEditor() {
      if (editorModal.mode !== 'edit' || !editorModal.sessionId) return;
      if (!window.confirm('确定要删除这场练习记录吗？删除后统计将自动重算。')) {
        return;
      }
      await deleteSessionById(editorModal.sessionId);
      await reloadFromDb();
      editorModal.visible = false;
      showToast('已删除该场练习记录');
    }

    // ==================== 记录页：统计汇总与月历 ====================

    const stats = computed(() =>
      computeStatistics({
        sessions: sessions.value,
        details: details.value,
        items: items.value,
        categories: categories.value
      })
    );

    const calendarCells = computed(() => {
      const ym = currentCalendarMonth.value || toLocalDateString(getNow()).slice(0, 7);
      const [year, month] = ym.split('-').map(Number);
      const firstDay = new Date(year, month - 1, 1);
      // 周一作为每周第一列 (0..6 -> Mon..Sun)
      const startWeekday = (firstDay.getDay() + 6) % 7;
      const daysInMonth = new Date(year, month, 0).getDate();
      const todayStr = toLocalDateString(nowTick.value);

      const cells = [];
      for (let i = 0; i < startWeekday; i++) {
        cells.push({ empty: true, key: `empty_${i}` });
      }
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const dayRecord = stats.value.byDateMap[dateStr] || null;
        cells.push({
          empty: false,
          key: dateStr,
          dayNum: d,
          dateStr,
          isToday: dateStr === todayStr,
          isSelected: dateStr === selectedCalendarDate.value,
          hasPractice: Boolean(dayRecord && dayRecord.sessionCount > 0),
          sessionCount: dayRecord ? dayRecord.sessionCount : 0,
          effectiveSeconds: dayRecord ? dayRecord.effectiveSeconds : 0
        });
      }
      return cells;
    });

    function shiftCalendarMonth(deltaMonths) {
      const ym = currentCalendarMonth.value || toLocalDateString(getNow()).slice(0, 7);
      const [y, m] = ym.split('-').map(Number);
      const dt = new Date(y, m - 1 + deltaMonths, 1);
      currentCalendarMonth.value = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    }

    function jumpToTodayCalendar() {
      const today = toLocalDateString(getNow());
      currentCalendarMonth.value = today.slice(0, 7);
      selectedCalendarDate.value = today;
    }

    const selectedDaySessions = computed(() => {
      const rec = stats.value.byDateMap[selectedCalendarDate.value];
      return rec ? rec.sessions : [];
    });

    function getSessionDetailsDisplay(sessionId) {
      const list = stats.value.detailsBySession[sessionId] || [];
      return list
        .filter((d) => d.practiced)
        .map((d) => {
          const key = buildTargetKey({
            categoryId: d.categoryId,
            itemId: d.itemId,
            pieceId: d.pieceId
          });
          let label = getTargetDisplayName(key);
          // 简洁去掉前缀「曲目：」使标签更紧凑
          if (label.startsWith('曲目：')) {
            label = `🎵 ${label.slice(3)}`;
          }
          let durText = '';
          if (d.allocatedSeconds !== null && d.allocatedSeconds !== undefined) {
            const approx = d.durationSource === 'estimated';
            durText = formatDurationCN(d.allocatedSeconds, { approx });
          } else {
            durText = '时长未记';
          }
          return {
            id: d.id,
            label,
            durText,
            source: d.durationSource
          };
        });
    }

    // ==================== 第三轮：CSV 分析导出与完整备份恢复 ====================

    async function handleExportCsv() {
      const { sessionsCsv, detailsCsv, sessionCount } = generateAnalysisCsvFiles({
        sessions: sessions.value,
        details: details.value,
        items: items.value,
        categories: categories.value
      });
      const dateTag = toLocalDateString(getNow());
      triggerBrowserDownload(`练琴记录_场次表_${dateTag}.csv`, sessionsCsv, 'text/csv;charset=utf-8');
      setTimeout(() => {
        triggerBrowserDownload(`练琴记录_明细表_${dateTag}.csv`, detailsCsv, 'text/csv;charset=utf-8');
      }, 350);

      const nowStr = new Date(getNow()).toLocaleString('zh-CN');
      await saveSetting('lastCsvExportAt', nowStr);
      settings.value.lastCsvExportAt = nowStr;
      showToast(`已导出场次表（${sessionCount} 场）与明细表 CSV`);
    }

    async function handleExportFullBackup() {
      const now = getNow();
      const nowStr = new Date(now).toLocaleString('zh-CN');
      const nextSettings = {
        ...settings.value,
        lastBackupExportAt: nowStr
      };
      const jsonContent = buildFullBackupJson(
        {
          categories: categories.value,
          items: items.value,
          sessions: sessions.value,
          details: details.value,
          settings: nextSettings
        },
        now
      );
      const dateTag = toLocalDateString(now);
      triggerBrowserDownload(`练琴记录_完整备份_v1_${dateTag}.json`, jsonContent, 'application/json;charset=utf-8');
      await saveSetting('lastBackupExportAt', nowStr);
      settings.value = nextSettings;
      showToast('已导出完整备份 JSON 文件');
    }

    function handleSelectBackupFile(event) {
      backupErrorMsg.value = '';
      const file = event.target.files && event.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || '');
        const check = validateBackupJson(text);
        event.target.value = ''; // 允许重复选同一文件

        if (!check.ok) {
          backupErrorMsg.value = check.error;
          showToast('备份校验未通过，原数据完整保留');
          return;
        }

        restoreModal.fileName = file.name;
        restoreModal.summary = check.summary;
        restoreModal.parsedData = check.parsedData;
        restoreModal.visible = true;
      };
      reader.onerror = () => {
        event.target.value = '';
        backupErrorMsg.value = '读取文件失败，原数据未受影响。';
      };
      reader.readAsText(file, 'utf-8');
    }

    function cancelRestoreBackup() {
      restoreModal.visible = false;
      restoreModal.parsedData = null;
      restoreModal.summary = null;
      showToast('已取消恢复，原数据未改动');
    }

    async function confirmRestoreBackup() {
      if (!restoreModal.parsedData) return;
      if (draft.value) {
        if (!window.confirm('当前还有一场未保存的进行中草稿，恢复备份将覆盖本机全部数据（含未保存草稿）。确定继续吗？')) {
          return;
        }
      }
      const nowStr = new Date(getNow()).toLocaleString('zh-CN');
      const payload = {
        ...restoreModal.parsedData,
        settings: {
          ...(restoreModal.parsedData.settings || {}),
          lastBackupRestoreAt: nowStr
        }
      };
      await replaceAllDataAtomically(payload);
      restoreModal.visible = false;
      restoreModal.parsedData = null;
      restoreModal.summary = null;
      await reloadFromDb();
      showToast('完整备份已成功恢复');
    }

    async function handleClearAllLocalData() {
      if (!window.confirm('确定要清空本机所有练琴记录、曲目与草稿吗？建议先导出完整备份 JSON。')) {
        return;
      }
      await resetToEmptyEnvironment();
      await reloadFromDb();
      showToast('已清空本机数据并恢复初始状态');
    }

    // 暴露调试与自动化验收测试钩子（仅用于浏览器端 T01-T10 精确时间模拟与校验，不影响正常用户操作）
    if (typeof window !== 'undefined') {
      window.__PIANO_APP_TEST_API__ = {
        setNowProvider,
        getNow,
        syncClockNow,
        reloadFromDb,
        resetToEmptyEnvironment,
        getState: () => ({
          activeTab: activeTab.value,
          practiceStage: practiceStage.value,
          categories: categories.value,
          items: items.value,
          sessions: sessions.value,
          details: details.value,
          draft: draft.value,
          liveMetrics: liveMetrics.value,
          stats: stats.value,
          latestTaskInfo: latestTaskInfo.value,
          reviewForm,
          editorModal,
          piecePickerModal,
          piecePickerSearchState: piecePickerSearchState.value,
          visibleHomePieces: visibleHomePieces.value,
          visibleReviewPieces: visibleReviewPieces.value,
          backupErrorMsg: backupErrorMsg.value
        }),
        actions: {
          setActiveTab: (t) => { activeTab.value = t; },
          handleStartPractice,
          handlePausePractice,
          handleResumePractice,
          handleSwitchOrStartSubTimer,
          handleFinishPractice,
          handleSaveReviewSession,
          addNewPiece,
          addNewSubItem,
          openPiecePickerModal,
          handlePickSinglePiece,
          handleCreatePieceFromPicker,
          confirmRenameItem,
          startRenameItem,
          toggleArchiveItem,
          openManualEntryModal,
          openEditSessionModal,
          handleSaveEditorModal,
          fillAllTotalIntoTarget,
          onEntryMinutesInput,
          onEntryCheckChange,
          generateAnalysisCsvFiles: () =>
            generateAnalysisCsvFiles({
              sessions: sessions.value,
              details: details.value,
              items: items.value,
              categories: categories.value
            }),
          buildFullBackupJson: () =>
            buildFullBackupJson({
              categories: categories.value,
              items: items.value,
              sessions: sessions.value,
              details: details.value,
              settings: settings.value
            }),
          validateBackupJson,
          replaceAllDataAtomically
        }
      };
    }

    return {
      isReady,
      activeTab,
      categories,
      items,
      sessions,
      details,
      draft,
      settings,
      toastMessage,
      isSavingSession,
      expandedCategories,
      quickPieceName,
      quickSubItemInputs,
      reviewForm,
      reviewAllocationSummary,
      editorModal,
      editorAllocationSummary,
      currentCalendarMonth,
      selectedCalendarDate,
      calendarCells,
      selectedDaySessions,
      stats,
      mineNewPieceName,
      mineSubCategory,
      mineNewSubName,
      showArchivedPieces,
      showArchivedSubItems,
      renamingItem,
      restoreModal,
      backupErrorMsg,
      sessionSelectedPieceIds,
      piecePickerModal,
      piecePickerSearchState,
      mineSimilarMatches,

      // 计算与辅助函数
      activePieces,
      archivedPieces,
      allPieces,
      lastPracticedPieceIds,
      visibleHomePieces,
      visibleReviewPieces,
      visibleEditorPieces,
      getActiveSubItemsByCategory,
      getAllSubItemsByCategory,
      getTargetDisplayName,
      latestTaskInfo,
      practiceStage,
      liveMetrics,
      isTargetCheckedDuringRun,
      buildTargetKey,
      formatClock,
      formatDurationCN,
      formatTimeHM,
      formatPieceStatSummary,
      getSessionDetailsDisplay,

      // 事件处理器
      handleStartPractice,
      handlePausePractice,
      handleResumePractice,
      handleSwitchOrStartSubTimer,
      handleQuickCheckInPractice,
      handleFinishPractice,
      persistReviewDraftSnapshot,
      onEntryMinutesInput,
      onEntryCheckChange,
      fillAllTotalIntoTarget,
      handleSaveReviewSession,
      handleDiscardDraft,
      handleQuickAddPieceOnHome,
      handleQuickAddPieceInEditor,
      openPiecePickerModal,
      closePiecePickerModal,
      clearPiecePickerQuery,
      togglePiecePickerMultiMode,
      togglePieceInMultiSelect,
      handlePickSinglePiece,
      handleConfirmMultiPickPieces,
      handleCreatePieceFromPicker,
      handleQuickAddSubItem,
      handleMineAddPiece,
      handleMineAddSubItem,
      startRenameItem,
      cancelRenameItem,
      confirmRenameItem,
      toggleArchiveItem,
      openManualEntryModal,
      openEditSessionModal,
      closeEditorModal,
      setEditorQuickDate,
      handleSaveEditorModal,
      handleDeleteSessionInEditor,
      shiftCalendarMonth,
      jumpToTodayCalendar,
      handleExportCsv,
      handleExportFullBackup,
      handleSelectBackupFile,
      cancelRestoreBackup,
      confirmRestoreBackup,
      handleClearAllLocalData
    };
  }
});

app.mount('#app');

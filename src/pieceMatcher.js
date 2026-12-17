/**
 * 练琴记录 V1 - 智能曲名归一化与相似曲目匹配引擎
 *
 * 解决痛点：
 * - 「车尔尼599第25」「599二十五」「599练习曲25」「599 25」其实是同一首曲子
 * - 「人生的旋转木马」与「人生旋转木马」（多一个/少一个「的」、书名号、空格、大小写）其实是同一首曲子
 */

const CN_DIGIT_MAP = {
  零: 0, 〇: 0,
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9
};

/**
 * 将一段中文数字字符串（如 "二十五"、"五百九十九"、"十二"、"五九九"）转为阿拉伯数字字符串
 * @param {string} cnStr
 * @returns {string}
 */
export function chineseNumberToArabic(cnStr) {
  if (!cnStr) return '';

  // 若不含十/百/千（例如「五九九」按位直读）
  if (!/[十百千]/.test(cnStr)) {
    let digits = '';
    for (const ch of cnStr) {
      if (CN_DIGIT_MAP[ch] !== undefined) {
        digits += String(CN_DIGIT_MAP[ch]);
      }
    }
    return digits || cnStr;
  }

  let total = 0;
  let current = 0;
  const unitMap = { 十: 10, 百: 100, 千: 1000 };

  for (let i = 0; i < cnStr.length; i++) {
    const ch = cnStr[i];
    if (CN_DIGIT_MAP[ch] !== undefined) {
      current = CN_DIGIT_MAP[ch];
    } else if (unitMap[ch]) {
      const u = unitMap[ch];
      if (current === 0 && ch === '十' && i === 0) {
        current = 1; // "十二" -> 10 + 2
      }
      total += current * u;
      current = 0;
    }
  }
  total += current;
  return String(total);
}

/**
 * 把文本中连续出现的中文数字片段替换为阿拉伯数字
 * 例如：「车尔尼599第二十五首」 -> 「车尔尼599第25首」，「599二十五」 -> 「599 25」
 * @param {string} text
 * @returns {string}
 */
export function normalizeChineseNumbersInText(text) {
  if (!text) return '';
  return String(text).replace(/[零〇一二两三四五六七八九十百千]+/g, (match) => {
    // 防止把单个日常词误转太激进：但在曲名场景下「第一行」「二十五」「一号」转成数字恰恰有利于匹配
    const converted = chineseNumberToArabic(match);
    return ` ${converted} `;
  });
}

/**
 * 提取曲名特征指纹：
 * - rawTrimmed: 去除首尾空白的原名
 * - numbers: 按顺序提取出的所有阿拉伯数字编号数组（例如 ["599", "25"]）
 * - coreText: 去掉标点符号、书名号、空格、数字，以及常见虚词/修饰词（「的」「之」「第」「首」「曲」「号」「练习曲」「no」「op」）后的核心文字骨架
 * - compactFull: 仅去掉标点空格与「的」并将中文数字转阿拉伯数字后的紧凑串
 *
 * @param {string} rawName
 */
export function extractPieceFingerprint(rawName) {
  const rawTrimmed = String(rawName || '').trim();
  const lower = rawTrimmed.toLowerCase();
  const withArabic = normalizeChineseNumbersInText(lower);

  // 提取所有数字序列（去掉前导 0，如 "025" -> "25"）
  const rawNums = withArabic.match(/\d+/g) || [];
  const numbers = rawNums.map((n) => String(Number(n)));

  // 紧凑串：去掉所有标点、括号、书名号、空格及常见助词「的」「之」
  const strippedPunct = withArabic.replace(
    /[\s·•\-_—~～!！?？,，.。:：;；'"“”‘’()（）[\]【】《》<>\/\\de的之]+/g,
    ''
  );

  // 核心骨架：进一步移除数字及钢琴曲目常见套词（练习曲、车尔尼、拜厄、哈农保留作曲家/教材还是不移除？注意：不同教材可能有同号，如 599 第 25 vs 849 第 25，已有数字 599/849 区分；而「车尔尼599第25」与「599二十五」一个是带车尔尼一个没带！）
  // 所以单独提取一个「去除通用编号修饰词（练习曲/第/首/条/课/曲/号/op/no）」后的文字词干
  const textWithoutNums = withArabic
    .replace(/\d+/g, ' ')
    .replace(/[\s·•\-_—~～!！?？,，.。:：;；'"“”‘’()（）[\]【】《》<>\/\\]+/g, '')
    .replace(/练习曲|乐曲|奏鸣曲|圆舞曲|进行曲|变奏曲|前奏曲|夜曲|狂想曲|协奏曲/g, (m) => m) // 保留曲式名用于非编号曲
    .replace(/(?:练习曲|第|首|条|号|课|曲|章|op|no|p|page|的|之)/gi, '');

  return {
    rawTrimmed,
    lower,
    numbers,
    compactFull: strippedPunct,
    coreText: textWithoutNums
  };
}

/**
 * 计算两个字符串的二元组 Dice 相似度 (0 ~ 1)，对中文漏字/多字非常稳健
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function calcBigramSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length === 1 || b.length === 1) {
    return a.includes(b) || b.includes(a) ? 0.8 : 0;
  }
  const bigramsA = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      intersection += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

/**
 * 比较用户输入查询 query 与某首已有曲目 pieceName 的匹配度及命中原因
 *
 * 返回：
 * - matched: boolean
 * - score: number (越高越优先，100 为完全/等价同名，85-95 为编号完全一致或高度相似，60-84 为包含或模糊相似)
 * - reason: string（直接展示在曲名下方的清爽提示，如「编号相同 · 599 / 25」「名称高度相似」「完全匹配」）
 * - isExactEquivalent: boolean（当完全同名或去「的」/书名号后完全一致时为 true，避免重复新建完全一样的曲子）
 *
 * @param {string} query
 * @param {string} existingName
 */
export function matchPieceSimilarity(query, existingName) {
  const q = extractPieceFingerprint(query);
  const t = extractPieceFingerprint(existingName);

  if (!q.rawTrimmed) {
    return { matched: true, score: 10, reason: '', isExactEquivalent: false };
  }

  // 1. 原字面忽略大小写完全一致
  if (q.lower === t.lower) {
    return {
      matched: true,
      score: 100,
      reason: '已有同名曲目',
      isExactEquivalent: true
    };
  }

  // 2. 去掉书名号/空格/「的」且中文数字归一后完全一致（如《人生的旋转木马》 vs 人生旋转木马）
  if (q.compactFull && q.compactFull === t.compactFull) {
    return {
      matched: true,
      score: 98,
      reason: '名称相同（仅标点或助词差异）',
      isExactEquivalent: false
    };
  }

  // 3. 编号序列完全一致（解决：车尔尼599第25 vs 599二十五 vs 599练习曲25 vs 599 25）
  if (q.numbers.length > 0 && t.numbers.length > 0) {
    const sameNumbers =
      q.numbers.length === t.numbers.length &&
      q.numbers.every((num, idx) => num === t.numbers[idx]);

    if (sameNumbers) {
      // 检查文字部分是否冲突：如果一边为空（如 "599 25"）或一边包含另一边（如 "车尔尼" vs ""），直接判定为同一编号曲目！
      const eitherEmptyOrContained =
        !q.coreText ||
        !t.coreText ||
        q.coreText.includes(t.coreText) ||
        t.coreText.includes(q.coreText) ||
        calcBigramSimilarity(q.coreText, t.coreText) >= 0.45;

      if (eitherEmptyOrContained) {
        return {
          matched: true,
          score: 95,
          reason: `编号相同 · ${q.numbers.join(' / ')}`,
          isExactEquivalent: false
        };
      }
      // 即便文字不同（如 "巴赫创意曲 1" vs "肖邦练习曲 1"），只有单个短数字时不强判同曲，但若有双编号（如 599 / 25）大概率也是同一首
      if (q.numbers.length >= 2) {
        return {
          matched: true,
          score: 86,
          reason: `编号相同 · ${q.numbers.join(' / ')}`,
          isExactEquivalent: false
        };
      }
    }

    // 子集编号匹配（如输入 "599" 搜索所有 599 曲目，或输入 "25" 搜带 25 的曲目）
    const allQueryNumsInTarget = q.numbers.every((num) => t.numbers.includes(num));
    if (allQueryNumsInTarget && (!q.coreText || t.coreText.includes(q.coreText) || t.compactFull.includes(q.coreText))) {
      return {
        matched: true,
        score: 78,
        reason: `包含编号 · ${q.numbers.join(' / ')}`,
        isExactEquivalent: false
      };
    }
  }

  // 4. 子串包含匹配（忽略「的」、书名号与大小写）
  if (
    q.compactFull &&
    t.compactFull &&
    (t.compactFull.includes(q.compactFull) || q.compactFull.includes(t.compactFull))
  ) {
    return {
      matched: true,
      score: 84,
      reason: '名称相近',
      isExactEquivalent: false
    };
  }

  // 5. 核心文字骨架高度相似（多一两个字、少一两个字、顺序微调）
  if (q.coreText.length >= 2 && t.coreText.length >= 2) {
    const sim = calcBigramSimilarity(q.coreText, t.coreText);
    if (sim >= 0.5) {
      return {
        matched: true,
        score: Math.round(60 + sim * 30),
        reason: sim >= 0.72 ? '名称高度相似' : '名称相似',
        isExactEquivalent: false
      };
    }
  }

  return { matched: false, score: 0, reason: '', isExactEquivalent: false };
}

/**
 * 搜索并按相关度排序已有曲目列表（含在练与已归档）
 * @param {string} query
 * @param {Array} allPieces - itemType === 'piece' 的全部曲目
 * @param {Set<string>} [recentPieceIds] - 最近一次练过的曲目 ID 集合（无搜索词时优先排在最前）
 */
export function searchAndRankPieces(query, allPieces = [], recentPieceIds = new Set()) {
  const q = String(query || '').trim();

  if (!q) {
    // 无搜索词时：最近一次练过的优先 -> 在练优先 -> 最近更新优先
    return [...allPieces]
      .sort((a, b) => {
        const aRecent = recentPieceIds.has(a.id) ? 1 : 0;
        const bRecent = recentPieceIds.has(b.id) ? 1 : 0;
        if (aRecent !== bRecent) return bRecent - aRecent;
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      })
      .map((piece) => ({
        piece,
        score: recentPieceIds.has(piece.id) ? 50 : 10,
        reason: recentPieceIds.has(piece.id)
          ? '上次练过'
          : (piece.status === 'archived' ? '已归档曲目（选用即恢复）' : ''),
        isExactEquivalent: false
      }));
  }

  const results = [];
  let hasExactSameName = false;

  for (const piece of allPieces) {
    const m = matchPieceSimilarity(q, piece.name);
    if (m.matched) {
      if (m.isExactEquivalent) hasExactSameName = true;
      results.push({
        piece,
        score: m.score + (piece.status === 'active' ? 1 : 0),
        reason: piece.status === 'archived' ? `${m.reason} · 已归档` : m.reason,
        isExactEquivalent: m.isExactEquivalent
      });
    }
  }

  results.sort((a, b) => b.score - a.score);
  return {
    query: q,
    hasExactSameName,
    matches: results
  };
}

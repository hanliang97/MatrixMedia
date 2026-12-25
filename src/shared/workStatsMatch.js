"use strict";

/**
 * 作品标题归一化与匹配工具（供 CLI stats-work 与本地 HTTP /stats/work 共用）。
 *
 * 背景：抖音创作平台 work_list 接口返回的 it.description 往往是
 * 「标题 简介 #话题1 #话题2」拼接串（可达 200+ 字），
 * 此前直接做 w.title === queryTitle 全等匹配会导致所有带简介/话题的抖音视频必定漏查。
 */

export function normalizeWorkTitle(value) {
  return String(value || "")
    .replace(/[\u200B\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 回填公开链接时只允许完整标题或正文拼接边界，避免在简介中误认同名词。 */
export function matchesVideoTitle(platform, expected, work) {
  const title = normalizeWorkTitle(expected);
  if (!title || !work) return false;
  const text = normalizeWorkTitle(work.title);
  const itemTitle = normalizeWorkTitle(work.itemTitle);
  if (itemTitle) return itemTitle === title;
  if (text === title) return true;
  return ["抖音", "快手"].includes(platform) && text.startsWith(title) &&
    /^[\s#]/.test(text.slice(title.length));
}

/**
 * 在作品列表中按标题查找对应作品（列表默认按发布时间倒序）：
 * 1) 优先精确匹配归一化后的 w.title 或 w.itemTitle；
 * 2) 若查询串不少于 4 个 Unicode 码点，仅对缺少有效 itemTitle 的作品尝试前缀匹配：
 *    w.title 以 query 开头，且紧随其后为字符串末尾、空白或 '#'，
 *    避免短词（如 "AI"）误匹配 "AI工具..."。
 *    注意：带有效短标题（itemTitle）的作品不参与前缀匹配——短标题才是它的
 *    权威标题，用「标题 简介 #话题」拼接串做前缀匹配会误命中同名前缀的其它
 *    作品（#209：查《周末探店》命中《周末探店 第二集》）。
 */
export function findWorkByTitle(works, queryTitle) {
  const list = Array.isArray(works) ? works : [];
  const query = normalizeWorkTitle(queryTitle);
  if (!query) return null;

  // 1. 精确匹配（title 或 itemTitle）
  // 注意：归一化会抹平零宽字符等差异，两条不同标题可能归一化成同一个串。
  // 此时不能「取第一条」——那会把 A 的播放量算到 B 头上（#162）。
  // 若精确匹配命中多条，再按原始标题二次区分；仍无法唯一确定就返回 null（宁可查不到，也不给错数）。
  const exactMatches = list.filter((w) => {
    if (!w) return false;
    if (normalizeWorkTitle(w.title) === query) return true;
    if (w.itemTitle && normalizeWorkTitle(w.itemTitle) === query) return true;
    return false;
  });
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) {
    // 先用未归一化的原始标题做一次严格相等，能唯一确定就用它
    const raw = String(queryTitle || "").trim();
    const strict = exactMatches.filter(
      (w) => String(w.title || "").trim() === raw || String(w.itemTitle || "").trim() === raw
    );
    if (strict.length === 1) return strict[0];
    // 无法唯一确定：返回 null，让调用方报「未找到」，而不是返回错误作品的数据
    return null;
  }

  // 2) 边界感知前缀匹配（兼容抖音「标题 简介 #话题」拼接存储）
  if (Array.from(query).length < 4) return null;
  // 前缀匹配同样可能命中多条（不同作品共用同一标题前缀），
  // 命中多条时无法确定是哪一条，返回 null 而不是随便取第一条（#162）。
  const boundaryMatches = list.filter((w) => {
    // 有有效短标题的记录不参与前缀匹配：短标题才是权威标题，
    // 拿拼接串去前缀匹配会命中同名前缀的其它作品（#209 / #214 同一处修复）。
    if (!w || normalizeWorkTitle(w.itemTitle)) return false;
    const wt = normalizeWorkTitle(w.title);
    if (!wt.startsWith(query)) return false;
    if (wt.length === query.length) return true;
    const nextChar = wt.slice(query.length, query.length + 1);
    return /^[\s#]$/.test(nextChar);
  });
  return boundaryMatches.length === 1 ? boundaryMatches[0] : null;
}

/**
 * 在作品列表中按作品 ID 精确查找（#195）。
 * 同一账号有同名视频时 findWorkByTitle 按 #162 返回 null，这里给一条按 ID 跟踪的入口。
 * 全程按字符串比较：雪花 ID 超过 2^53 时转成 Number 会丢精度
 * （"9007199254740992" 与 "9007199254740993" 转 Number 后相等）。
 * 命中多条（重复 ID）时同样无法区分，返回 null —— 与 findWorkByTitle 的消歧哲学一致，不随便取第一条。
 */
export function findWorkById(works, workId) {
  if (typeof workId !== "string" || !workId) return null;
  const list = Array.isArray(works) ? works : [];
  const hits = list.filter((w) => w && String(w.workId) === workId);
  return hits.length === 1 ? hits[0] : null;
}

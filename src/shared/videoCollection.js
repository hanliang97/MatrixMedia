"use strict";

export const SUPPORTED_COLLECTION_PLATFORMS = ["抖音", "小红书", "百家号"];

export const COLLECTION_PLACEHOLDER_LABELS = [
  "不选择合集",
  "暂不选择合集",
  "选择合集",
  "加入合集",
  "请选择合集",
  "创建合集",
];

export function normalizeCollectionName(value) {
  if (value == null) return "";
  return String(value)
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isCollectionSupportedPlatform(platform) {
  return SUPPORTED_COLLECTION_PLATFORMS.includes(
    String(platform || "").trim()
  );
}

export function isCollectionPlaceholder(label) {
  const norm = normalizeCollectionName(label);
  if (!norm) return false;
  return COLLECTION_PLACEHOLDER_LABELS.includes(norm);
}

export function extractOptionCandidateNames(rawText) {
  const text = String(rawText || "");
  const lines = text
    .split(/\r?\n/)
    .map((line) => normalizeCollectionName(line))
    .filter(Boolean);
  const full = normalizeCollectionName(text);
  const candidates = [];
  if (full) candidates.push(full);
  if (lines.length > 0 && !candidates.includes(lines[0])) {
    candidates.push(lines[0]);
  }
  return candidates;
}

export function matchCollectionOption(options, targetName, platformName = "平台") {
  const platformLabel = String(platformName || "平台").trim() || "平台";
  const target = normalizeCollectionName(targetName);
  if (!target || isCollectionPlaceholder(target)) {
    return {
      ok: false,
      reason: "invalid_target",
      error: "合集名称不能为空或为占位文案",
    };
  }

  const list = Array.isArray(options) ? options : [];
  const realOptions = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const raw = typeof item === "string" ? item : item && item.text;
    const normFull = normalizeCollectionName(raw);
    if (!normFull || isCollectionPlaceholder(normFull)) continue;
    const lines = String(raw || "")
      .split(/\r?\n/)
      .map((l) => normalizeCollectionName(l))
      .filter(Boolean);
    const firstLine = lines[0] || normFull;
    realOptions.push({
      index:
        item && typeof item === "object" && item.index != null ? item.index : i,
      text: String(raw || "").trim(),
      normFull,
      firstLine,
      x: item && typeof item === "object" ? item.x : undefined,
      y: item && typeof item === "object" ? item.y : undefined,
    });
  }

  if (realOptions.length === 0) {
    return {
      ok: false,
      reason: "empty",
      available: [],
      error: `${platformLabel}当前账号暂无可选合集（目标合集：「${target}」），请先在${platformLabel}创作者平台创建合集后再提交`,
    };
  }

  const available = [];
  for (const opt of realOptions) {
    if (!available.includes(opt.firstLine)) {
      available.push(opt.firstLine);
      if (available.length >= 10) break;
    }
  }

  const fullMatches = realOptions.filter((opt) => opt.normFull === target);
  // 精确匹配（整段文本全等）之外，还要看「首行同名」的项：
  // 下拉项常是多行（首行合集名 + 第二行作品数），一条带作品数、一条不带时，
  // 只看 fullMatches 会把另一条同名漏掉、判成不歧义然后误选（#169）。
  const firstLineMatches = realOptions.filter((opt) => opt.firstLine === target);
  const matches =
    fullMatches.length > 0 && firstLineMatches.length <= fullMatches.length
      ? fullMatches
      : firstLineMatches;

  if (matches.length === 0) {
    return {
      ok: false,
      reason: "not_found",
      available,
      error: `${platformLabel}合集列表中未找到目标合集「${target}」（当前可选：${available.join("、")}）`,
    };
  }

  if (matches.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      available,
      matchCount: matches.length,
      error: `${platformLabel}合集列表中存在 ${matches.length} 个同名合集「${target}」，为避免选错已中止发布`,
    };
  }

  return { ok: true, match: matches[0], available };
}

export function isCollectionReadbackMatched(selectedText, targetName) {
  const target = normalizeCollectionName(targetName);
  if (!target) return false;
  if (!normalizeCollectionName(selectedText)) return false;
  if (isCollectionPlaceholder(selectedText)) return false;
  return extractOptionCandidateNames(selectedText).includes(target);
}

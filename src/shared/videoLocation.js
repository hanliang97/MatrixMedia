"use strict";

// 与平台 DOM 解耦。只把完整地点名当作名称，区域和街道绝不能作为名称候选。
export const VIDEO_LOCATION_PLATFORMS = ["抖音", "快手", "视频号"];

export function normalizeLocationText(text) {
  return String(text ?? "")
    .replace(/[\u200b\ufeff]/g, "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseVideoAddress(value, platform) {
  if (platform && !VIDEO_LOCATION_PLATFORMS.includes(platform)) {
    throw new Error(platform + "暂不支持视频位置，请移除位置或单独发布");
  }
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("位置应为单行文本");
  }
  const parts = value.split("|").map(normalizeLocationText);
  const name = parts.pop();
  const areas = parts.length ? parts[0].split("/").map(normalizeLocationText) : [];
  if (
    !name || parts.length > 1 || areas.some((part) => !part) ||
    /^-/.test(value.trim()) || /^(不显示位置|不展示位置|添加位置|选择位置|所在位置|搜索位置|无位置)$/.test(name)
  ) {
    throw new Error("请填写地点全名或「省/市/区|地点全名」，不能包含空段");
  }
  return { name, areas, address: areas.length ? areas.join("/") + "|" + name : name };
}

function hasAreas(detail, areas) {
  if (!areas.length) return true;
  const line = normalizeLocationText(detail).replace(/^(中华人民共和国|中国)(?=.{2,8}[省市区])/u, "$1 ").replace(/[\s/·,，、-]+/g, " ").trim();
  // 只比较完整行政段或去掉后缀的简称。到区县或道路即停止，不能从后面的街名补齐区域。
  const parts = /(\S+?)(特别行政区|自治区|自治州|地区|省|市(?!区|县)|区|县|旗|盟|路|街|巷|弄|大道|胡同|(?= |$)) */gu;
  const road = /^(?:[东南西北中]?路|街(?!道)|巷|弄|大道|大街|公路|胡同)/;
  let next = 0;
  for (const match of line.matchAll(parts)) {
    const [, stem, suffix] = match;
    if (road.test(suffix)) return false;
    const terminal = /^(区|县|旗)$/.test(suffix) && stem !== "市辖";
    if (areas[next] === stem + suffix || areas[next] === stem) {
      if (++next === areas.length) {
        const rest = line.slice(match.index + match[0].length);
        // “天河区路”不能当作“天河区”，但“台州市路桥区”有下一级行政区。
        return !road.test(rest) || (!terminal && /^\p{Script=Han}{2,3}[区县市]/u.test(rest));
      }
    }
    if (terminal) return false;
  }
  return false;
}

// 不按距离、列表顺序或模糊相似度猜测；重名时由用户补充区域消歧。
export function matchVideoLocation(target, rows) {
  const sameName = rows.filter((row) => normalizeLocationText(row.name) === target.name);
  const matches = sameName.filter((row) => hasAreas(row.detail, target.areas));
  if (!matches.length) throw new Error("位置无精确匹配，已中止提交，请核对地点全名和区域");
  if (matches.length !== 1) throw new Error("位置重名，已中止提交，请补充省/市/区等区域信息");
  return matches[0];
}

export function assertVideoLocationReadback(target, selected, actual) {
  if (
    !actual || normalizeLocationText(actual.name) !== target.name ||
    (selected.id && actual.id && selected.id !== actual.id) ||
    (actual.detail && !hasAreas(actual.detail, target.areas))
  ) {
    throw new Error("所选位置回读不一致，已中止提交");
  }
}

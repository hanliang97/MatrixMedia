"use strict";

import { resolvePublishPlatform } from "./publishPlatforms.js";

const LOCATION_PLATFORMS = new Set(["抖音", "快手", "视频号"]);

// 多平台共用同一位置时，只有快手保留竖线前的地区路径。
export function validateVideoLocation(platform, address, hasProduct = false) {
  const raw = String(address == null ? "" : address).trim();
  if (!raw) return { ok: true, value: "" };

  const canonicalPlatform = resolvePublishPlatform(platform);
  if (!LOCATION_PLATFORMS.has(canonicalPlatform)) {
    return { ok: true, value: "" };
  }

  if (canonicalPlatform === "抖音" && hasProduct) {
    return { ok: false, error: "抖音商品挂车与发布位置暂不兼容" };
  }

  const parts = raw.split("|");
  if (parts.length > 2) {
    return { ok: false, error: "发布位置格式错误：最多使用一个 | 分隔地区和地点" };
  }
  const poi = String(parts[parts.length - 1] || "").trim();
  if (!poi) return { ok: false, error: "发布位置必须包含 POI 名称" };

  if (parts.length === 1) return { ok: true, value: poi };

  const region = String(parts[0] || "").trim();
  const regionSegments = region.split("/").map((item) => item.trim());
  if (
    !region ||
    regionSegments.length < 1 ||
    regionSegments.length > 3 ||
    regionSegments.some((item) => !item)
  ) {
    return {
      ok: false,
      error: "发布位置地区格式应为 1～3 级，例如 广东省/广州市/天河区|天河公园",
    };
  }

  return {
    ok: true,
    value: canonicalPlatform === "快手" ? `${regionSegments.join("/")}|${poi}` : poi,
  };
}

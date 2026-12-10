"use strict";

export const SUPPORTED_IMAGE_PLATFORMS = ["快手"];

export const IMAGE_POST_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

export const IMAGE_POST_MAX_COUNT = {
  快手: 31,
};

export const IMAGE_POST_TITLE_MAX_LEN = {
  快手: 500,
};

export const IMAGE_POST_DESC_MAX_LEN = {
  快手: 500,
};

export function isSupportedImagePlatform(platform) {
  return SUPPORTED_IMAGE_PLATFORMS.includes(String(platform || "").trim());
}

export function resolveImageUploadUrl(platform, cfg) {
  if (!cfg || typeof cfg !== "object") return "";
  return String(cfg.imageUpload || cfg.upload || "").trim();
}

export function getImageFileExt(filePath) {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const normalized = raw.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return "";
  return base.slice(dotIdx).toLowerCase();
}

export function normalizeImageTags(raw) {
  const text = String(raw || "").trim();
  if (!text) return [];
  const seen = new Set();
  const out = [];
  for (const part of text.split(/[\s,，;；、]+/)) {
    const cleaned = part.replace(/^#+/, "").trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function countCodePoints(text) {
  return Array.from(String(text || "")).length;
}

export function validateImagePostTitle(platform, title) {
  const pt = String(platform || "").trim();
  const trimmed = String(title || "").trim();
  if (!trimmed) {
    throw new Error("请填写图文标题");
  }
  const maxLen = IMAGE_POST_TITLE_MAX_LEN[pt] || 500;
  const len = countCodePoints(trimmed);
  if (len > maxLen) {
    throw new Error(
      `${pt || "图文"}标题长度不能超过 ${maxLen} 字（当前 ${len} 字）`
    );
  }
  return trimmed;
}

export function validateImagePostDescription(platform, description) {
  const pt = String(platform || "").trim();
  const trimmed = String(description || "").trim();
  const maxLen = IMAGE_POST_DESC_MAX_LEN[pt] || 500;
  const len = countCodePoints(trimmed);
  if (len > maxLen) {
    throw new Error(
      `${pt || "图文"}描述长度不能超过 ${maxLen} 字（当前 ${len} 字）`
    );
  }
  return trimmed;
}

function collapseWhitespace(text) {
  return String(text || "").replace(/\s+/g, "");
}

/**
 * 快手无独立标题框，图文与视频一样复用 #work-description-edit（上限 500 字）：
 *   1. 将标题与描述拼接（描述已以标题开头时不重复）
 *   2. 将 tags 规范化后以 #标签 形式追加（正文已包含 #标签 时去重）
 *   3. 校验合成总长度不超过 maxLen（默认 500），超长直接报错阻断
 */
export function composeKsImageDescription({
  title = "",
  description = "",
  tags = "",
  maxLen = IMAGE_POST_DESC_MAX_LEN["快手"],
} = {}) {
  const cleanTitle = String(title || "").trim();
  const cleanDesc = String(description || "").trim();

  let body = "";
  if (cleanTitle && cleanDesc) {
    body = collapseWhitespace(cleanDesc).startsWith(collapseWhitespace(cleanTitle))
      ? cleanDesc
      : `${cleanTitle}\n${cleanDesc}`;
  } else {
    body = cleanTitle || cleanDesc;
  }

  const tagList = Array.isArray(tags) ? tags : normalizeImageTags(tags);
  const appendTags = [];
  for (const tag of tagList) {
    const cleanTag = String(tag || "").replace(/^#+/, "").trim();
    if (!cleanTag) continue;
    const token = `#${cleanTag}`;
    if (!body.includes(token)) {
      appendTags.push(token);
    }
  }

  const fullText = appendTags.length
    ? body
      ? `${body}\n${appendTags.join(" ")}`
      : appendTags.join(" ")
    : body;

  const limit = Number(maxLen) > 0 ? Number(maxLen) : 500;
  const totalLen = countCodePoints(fullText);
  if (totalLen > limit) {
    throw new Error(
      `快手图文作品描述（含标题与标签）长度不能超过 ${limit} 字（当前 ${totalLen} 字）`
    );
  }
  return fullText;
}

export function validateImageFileList(platform, files, existsFn) {
  const pt = String(platform || "").trim();
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("请至少选择 1 张图片");
  }
  const maxCount = IMAGE_POST_MAX_COUNT[pt] || 31;
  if (files.length > maxCount) {
    throw new Error(
      `${pt || "图文"}最多支持上传 ${maxCount} 张图片（当前 ${files.length} 张）`
    );
  }
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const item = String(files[i] || "").trim();
    if (!item) {
      throw new Error(`第 ${i + 1} 张图片路径为空`);
    }
    const ext = getImageFileExt(item);
    if (!IMAGE_POST_EXTENSIONS.includes(ext)) {
      throw new Error(
        `不支持的图片格式（${ext || "无扩展名"}）: ${item}（仅支持 .png/.jpg/.jpeg/.webp）`
      );
    }
    if (typeof existsFn === "function" && !existsFn(item)) {
      throw new Error(`图片文件不存在: ${item}`);
    }
    out.push(item);
  }
  return out;
}

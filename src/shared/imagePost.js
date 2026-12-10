"use strict";

export const SUPPORTED_IMAGE_PLATFORMS = ["小红书"];

export const IMAGE_POST_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"];

export const IMAGE_POST_MAX_COUNT = {
  小红书: 18,
};

export const IMAGE_POST_TITLE_MAX_LEN = {
  小红书: 20,
};

export const IMAGE_POST_DESC_MAX_LEN = {
  小红书: 1000,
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
  const maxLen = IMAGE_POST_TITLE_MAX_LEN[pt] || 20;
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
  const maxLen = IMAGE_POST_DESC_MAX_LEN[pt] || 1000;
  const len = countCodePoints(trimmed);
  if (len > maxLen) {
    throw new Error(
      `${pt || "图文"}描述长度不能超过 ${maxLen} 字（当前 ${len} 字）`
    );
  }
  return trimmed;
}

export function validateImageFileList(platform, files, existsFn) {
  const pt = String(platform || "").trim();
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("请至少选择 1 张图片");
  }
  const maxCount = IMAGE_POST_MAX_COUNT[pt] || 18;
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

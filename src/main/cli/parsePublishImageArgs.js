"use strict";

import { buildAccountPartition } from "../../shared/accountPartition.js";
import {
  isSupportedImagePlatform,
  validateImageFileList,
  validateImagePostDescription,
  validateImagePostTitle,
} from "../../shared/imagePost.js";

const PLATFORM_ALIASES = {
  xhs: "小红书",
  xiaohongshu: "小红书",
  小红书: "小红书",
};

function normalizePlatform(platform) {
  const raw = String(platform || "").trim();
  const lower = raw.toLowerCase();
  return PLATFORM_ALIASES[raw] || PLATFORM_ALIASES[lower] || raw;
}

function readOptionValue(args, index, optionName) {
  const next = args[index + 1];
  if (next === undefined || String(next).startsWith("-")) {
    return { ok: false, error: `缺少 ${optionName} 的值` };
  }
  return { ok: true, value: next, nextIndex: index + 1 };
}

function hasNonBlank(value) {
  return String(value || "").trim().length > 0;
}

/**
 * 解析 `cli publish-image` 后的 argv（不含子命令名 publish-image）
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
export function parsePublishImageArgs(subArgv) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }

  const out = {
    platform: null,
    title: null,
    description: "",
    tags: "",
    images: [],
    phone: null,
    partition: null,
    draft: false,
    show: false,
    closeWindowAfterPublish: true,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--platform" || a === "-p") {
      const read = readOptionValue(args, i, "--platform");
      if (!read.ok) return { ok: false, error: read.error };
      out.platform = read.value;
      i = read.nextIndex;
    } else if (a === "--image" || a === "-i") {
      const read = readOptionValue(args, i, "--image");
      if (!read.ok) return { ok: false, error: read.error };
      const img = String(read.value || "").trim();
      if (img) out.images.push(img);
      i = read.nextIndex;
    } else if (a === "--images") {
      const read = readOptionValue(args, i, "--images");
      if (!read.ok) return { ok: false, error: read.error };
      String(read.value || "")
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((s) => out.images.push(s));
      i = read.nextIndex;
    } else if (a === "--title" || a === "-t") {
      const read = readOptionValue(args, i, "--title");
      if (!read.ok) return { ok: false, error: read.error };
      out.title = read.value;
      i = read.nextIndex;
    } else if (a === "--description" || a === "-d") {
      const read = readOptionValue(args, i, "--description");
      if (!read.ok) return { ok: false, error: read.error };
      out.description = read.value || "";
      i = read.nextIndex;
    } else if (a === "--tags") {
      const read = readOptionValue(args, i, "--tags");
      if (!read.ok) return { ok: false, error: read.error };
      out.tags = read.value || "";
      i = read.nextIndex;
    } else if (a === "--phone") {
      const read = readOptionValue(args, i, "--phone");
      if (!read.ok) return { ok: false, error: read.error };
      out.phone = String(read.value || "").trim();
      i = read.nextIndex;
    } else if (a === "--partition") {
      const read = readOptionValue(args, i, "--partition");
      if (!read.ok) return { ok: false, error: read.error };
      out.partition = String(read.value || "").trim();
      i = read.nextIndex;
    } else if (a === "--draft") {
      out.draft = true;
    } else if (a === "--show") {
      out.show = true;
    } else if (a === "--no-close-window") {
      out.closeWindowAfterPublish = false;
    } else {
      return {
        ok: false,
        error: `publish-image 不支持的参数: ${a}`,
      };
    }
  }

  if (!out.platform) {
    return {
      ok: false,
      error: "缺少 --platform（或 -p），小红书图文发布请使用 xhs / xiaohongshu / 小红书",
    };
  }

  const pt = normalizePlatform(out.platform);
  if (!isSupportedImagePlatform(pt)) {
    return { ok: false, error: `未知图文平台: ${out.platform}` };
  }
  out.platform = pt;

  if (!hasNonBlank(out.partition)) {
    if (!hasNonBlank(out.phone)) {
      return {
        ok: false,
        error: "缺少 --phone 或完整 --partition（与 GUI 一致，如 persist:1小红书）",
      };
    }
    out.partition = buildAccountPartition(out.phone, out.platform);
  }

  try {
    out.title = validateImagePostTitle(out.platform, out.title);
    out.description = validateImagePostDescription(out.platform, out.description);
    out.images = validateImageFileList(out.platform, out.images);
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }

  if (out.show) {
    console.warn("MatrixMedia: CLI publish-image 不显示浏览器窗口，已忽略 --show。");
    out.show = false;
  }

  return { ok: true, value: out };
}

export function publishImageHelpText() {
  return `用法: cli publish-image [选项]

必填:
  -p, --platform <名称>       目标平台，目前支持: xhs / xiaohongshu / 小红书
  -t, --title <文本>          图文标题（1-20 字）
  -i, --image <路径>          本地图片路径（可重复传多个，或改用 --images 逗号分隔；1-18 张，支持 .png/.jpg/.jpeg/.webp）
  --phone <账号标识>          账号手机号/分组名（推导 session 分区），或直接传 --partition

可选:
  --images <路径列表>         多张图片路径，用逗号或分号分隔（按顺序上传）
  -d, --description <文本>    作品正文（上限 1000 字）
  --tags <标签>               话题标签，逗号或空格分隔
  --partition <分区>          完整 Electron session partition，如 persist:1小红书
  --draft                     点击「暂存离开」保存到草稿箱，不公开发布
  -h, --help                  显示本帮助
`;
}

"use strict";

import { buildAccountPartition } from "../../shared/accountPartition.js";

const PLATFORM_ALIASES = {
  juejin: "掘金",
  jj: "掘金",
  掘金: "掘金",
  tt: "头条",
  toutiao: "头条",
  头条: "头条",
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

function useNonBlank(value, fallback) {
  const text = String(value || "").trim();
  return text ? value : fallback;
}

function hasNonBlank(value) {
  return String(value || "").trim().length > 0;
}

/**
 * 解析 `cli publish-article` 后的 argv（不含子命令名 publish-article）
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
export function parsePublishArticleArgs(subArgv) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }

  const out = {
    platform: null,
    title: null,
    content: "",
    file: null,
    cover: "",
    phone: null,
    partition: null,
    category: "前端",
    tags: "前端 Electron",
    summary: "",
    publishAt: null,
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
    } else if (a === "--title" || a === "-t") {
      const read = readOptionValue(args, i, "--title");
      if (!read.ok) return { ok: false, error: read.error };
      out.title = read.value;
      i = read.nextIndex;
    } else if (a === "--content") {
      const read = readOptionValue(args, i, "--content");
      if (!read.ok) return { ok: false, error: read.error };
      out.content = read.value || "";
      i = read.nextIndex;
    } else if (a === "--file" || a === "-f") {
      const read = readOptionValue(args, i, "--file");
      if (!read.ok) return { ok: false, error: read.error };
      out.file = read.value;
      i = read.nextIndex;
    } else if (a === "--cover") {
      const read = readOptionValue(args, i, "--cover");
      if (!read.ok) return { ok: false, error: read.error };
      out.cover = read.value || "";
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
    } else if (a === "--category") {
      const read = readOptionValue(args, i, "--category");
      if (!read.ok) return { ok: false, error: read.error };
      out.category = useNonBlank(read.value, out.category);
      i = read.nextIndex;
    } else if (a === "--tags") {
      const read = readOptionValue(args, i, "--tags");
      if (!read.ok) return { ok: false, error: read.error };
      out.tags = useNonBlank(read.value, out.tags);
      i = read.nextIndex;
    } else if (a === "--summary") {
      const read = readOptionValue(args, i, "--summary");
      if (!read.ok) return { ok: false, error: read.error };
      out.summary = read.value || "";
      i = read.nextIndex;
    } else if (a === "--publish-at") {
      const read = readOptionValue(args, i, "--publish-at");
      if (!read.ok) return { ok: false, error: read.error };
      out.publishAt = read.value;
      i = read.nextIndex;
    } else if (a === "--show") {
      out.show = true;
    } else if (a === "--no-close-window") {
      out.closeWindowAfterPublish = false;
    } else {
      return { ok: false, error: `不支持的文章发布参数: ${a}` };
    }
  }

  if (!out.platform) {
    return { ok: false, error: "缺少 --platform（或 -p），支持 juejin / 头条" };
  }

  const pt = normalizePlatform(out.platform);
  if (pt !== "掘金" && pt !== "头条") {
    return { ok: false, error: `未知平台: ${out.platform}` };
  }
  out.platform = pt;

  if (!hasNonBlank(out.partition)) {
    if (!hasNonBlank(out.phone)) {
      return {
        ok: false,
        error: "缺少 --phone 或完整 --partition（与 GUI 一致，如 persist:13800138000掘金）",
      };
    }
    // 历史规则先拼兜底 partition；执行层（cli publish-article）会按账号
    // 记录的 accountKey 重算标准 partition（传完整 --phone 也可命中）
    out.partition = buildAccountPartition(out.phone, out.platform);
  }

  if (pt === "掘金" && (!out.title || !String(out.title).trim())) {
    return { ok: false, error: "缺少 --title（或 -t）文章标题" };
  }

  if (pt === "头条") {
    if (hasNonBlank(out.title)) return { ok: false, error: "头条标题从文档自动导入，请勿传 --title；导入标题不得超过 30 字" };
    if (!hasNonBlank(out.file)) return { ok: false, error: "头条文章必须通过 --file 提供 .docx / .pdf / .txt 文档" };
    if (!/\.(docx|pdf|txt)$/i.test(String(out.file).trim())) return { ok: false, error: "头条文档仅支持 .docx / .pdf / .txt；.doc 请先另存为 .docx" };
    if (hasNonBlank(out.content)) return { ok: false, error: "头条文档导入会自动填充标题和正文，请勿同时传 --content" };
    if (args.some(a => ["--cover", "--category", "--tags", "--summary"].includes(a))) return { ok: false, error: "头条文章不支持掘金元数据参数" };
    out.tags = out.category = "";
    if (out.publishAt) return { ok: false, error: "头条 Word 文章暂不支持 CLI 定时发布" };
  } else if (!String(out.content || "").trim() && !hasNonBlank(out.file)) {
    return { ok: false, error: "缺少 --content 或 --file（至少提供正文或 Markdown 文件路径）" };
  }

  if (out.show) {
    console.warn("MatrixMedia: CLI publish-article 不显示浏览器窗口，已忽略 --show。");
    out.show = false;
  }

  return { ok: true, value: out };
}

export function publishArticleHelpText() {
  return `
用法: <应用> cli publish-article [选项]

选项:
  -p, --platform <id>   平台：juejin | tt | 头条（头条文章将公开发布，账号默认草稿设置仅适用于视频）
  -t, --title <text>    文章标题（掘金必填；头条从导入文档读取并限制 30 字）
      --content <text>  文章正文；与 --file 至少提供一个
  -f, --file <path>     正文文件；掘金支持 Markdown，头条支持 .docx/.pdf/.txt（最大 15 MB）
      --cover <path>    封面图片路径
      --phone <id>      账号手机号（与 GUI 账号树一致，可与 partition 二选一）
      --partition <p>   完整 session partition，如 persist:13800138000掘金
      --category <name> 分类，默认 "前端"
      --tags <text>     标签，默认 "前端 Electron"，多个标签用空格分隔
      --summary <text>  文章摘要
      --publish-at <t>  一次性定时发布，格式 "YYYY-MM-DD HH:mm:ss"
      --show            （已忽略）CLI 不显示浏览器窗口
      --no-close-window 发布后不自动关窗（仅 GUI 显示窗口时有效）
  -h, --help            显示帮助

示例:
  matrixmedia cli publish-article -p juejin --phone 13800138000 -t "标题" --content "正文"
  matrixmedia cli publish-article -p jj --phone 13800138000 -t "标题" -f ./article.md --tags "前端 Electron"
  matrixmedia cli publish-article -p 掘金 --partition persist:13800138000掘金 -t "标题" --content "正文" --publish-at "2026-05-13 10:00:00"
  matrixmedia cli publish-article -p tt --phone 13800138000 --file ./article.docx
`.trim();
}

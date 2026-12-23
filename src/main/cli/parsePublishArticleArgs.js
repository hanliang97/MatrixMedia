"use strict";

import { wordTitle, validateWordTarget } from "../../shared/wordArticle.js";
import { buildAccountPartition } from "../../shared/accountPartition.js";
import {
  isSupportedArticleFileExt,
  isSupportedArticlePlatform,
  validateBjhTitle,
  gzhArticleError,
  normalizeGzhSummary,
  zhihuTitleError,
} from "../../shared/articleContent.js";
import { ZHIHU_DEFAULT_STATEMENT, ZHIHU_STATEMENTS, zhihuStatementError } from "../../shared/zhihuStatement.js";
import { GZH_DEFAULT_STATEMENT, GZH_MEDIA_STATEMENT, GZH_STATEMENTS } from "../../shared/gzhStatement.js";

const PLATFORM_ALIASES = {
  juejin: "掘金",
  jj: "掘金",
  掘金: "掘金",
  bjh: "百家号",
  baijiahao: "百家号",
  百家号: "百家号",
  gzh: "公众号",
  微信公众号: "公众号",
  zhihu: "知乎",
  知乎: "知乎",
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

  const covers = [];
  const ttOptions = {}, bjhOptions = {};
  let noCover = false;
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
      covers.push(read.value.trim());
      out.cover = covers[0];
      i = read.nextIndex;
    } else if (a === "--no-cover") {
      noCover = true;
    } else if (a === "--gzh-mass-notify") {
      out.gzhMassNotify = true;
    } else if (a === "--gzh-statement") {
      if (out.gzhStatement !== undefined) return { ok: false, error: "公众号创作来源最多指定一次" };
      const read = readOptionValue(args, i, a);
      if (!read.ok) return read;
      out.gzhStatement = read.value.trim();
      i = read.nextIndex;
    } else if (a === "--zhihu-statement") {
      if (out.zhihuStatement !== undefined) return { ok: false, error: "知乎创作声明最多指定一次" };
      const read = readOptionValue(args, i, a);
      if (!read.ok) return read;
      out.zhihuStatement = read.value.trim();
      i = read.nextIndex;
    } else if (a === "--tt-statement") {
      const read = readOptionValue(args, i, a);
      if (!read.ok) return read;
      ttOptions.statements = [...(ttOptions.statements || []), read.value.trim()];
      i = read.nextIndex;
    } else if (a === "--tt-first") {
      ttOptions.first = true;
    } else if (a === "--tt-sync-micro") {
      ttOptions.syncMicro = true;
    } else if (a === "--bjh-ai") {
      bjhOptions.bjhAi = true;
    } else if (a === "--bjh-podcast" || a === "--no-bjh-podcast") {
      bjhOptions.podcast = a === "--bjh-podcast";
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
    } else if (a === "--draft") {
      out.draft = true;
    } else if (a === "--show") {
      out.show = true;
    } else if (a === "--no-close-window") {
      out.closeWindowAfterPublish = false;
    } else {
      return { ok: false, error: `不支持的文章发布参数: ${a}` };
    }
  }

  if (!out.platform) {
    return {
      ok: false,
      error:
        "缺少 --platform（或 -p），文章发布支持掘金、百家号、头条、知乎和公众号",
    };
  }

  const pt = normalizePlatform(out.platform);
  if (!isSupportedArticlePlatform(pt)) {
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

  if (pt !== "头条" && (noCover || Object.keys(ttOptions).length)) return { ok: false, error: "仅头条支持无封面及头条专属参数" };
  if (pt !== "百家号" && Object.keys(bjhOptions).length) return { ok: false, error: "仅百家号支持播客与百家号 AI 声明" };
  if (pt !== "知乎" && out.zhihuStatement !== undefined) return { ok: false, error: "仅知乎支持 --zhihu-statement" };
  if (pt !== "公众号" && out.gzhStatement !== undefined) return { ok: false, error: "仅公众号支持 --gzh-statement" };
  if (pt !== "公众号" && out.gzhMassNotify) return { ok: false, error: "仅公众号支持 --gzh-mass-notify" };
  if (pt === "掘金" && covers.length > 1) return { ok: false, error: "掘金仅支持单图封面" };
  if (pt === "公众号") {
    if (out.gzhMassNotify && out.draft) return { ok: false, error: "--gzh-mass-notify 仅用于立即发表，不能与 --draft 同用" };
    out.gzhMassNotify = out.gzhMassNotify === true;
    const unsupported = args.find(a => ["--content", "--publish-at", "--category", "--tags"].includes(a));
    if (unsupported) return { ok: false, error: "公众号 Word 导入不支持 " + unsupported };
    if (covers.length !== 1) return { ok: false, error: "公众号文章必须用 --cover 指定一张封面图片" };
    if (out.title == null) out.title = wordTitle(out.file);
    if (out.gzhStatement === undefined) out.gzhStatement = GZH_DEFAULT_STATEMENT;
    if (out.gzhStatement === GZH_MEDIA_STATEMENT && !out.show) {
      return { ok: false, error: "该公众号创作来源需加 --show，在微信窗口补充来源、事件时间和地点" };
    }
    const error = gzhArticleError({
      articleFilePath: out.file, title: out.title, coverPath: out.cover, summary: out.summary, gzhStatement: out.gzhStatement,
    });
    if (error) return { ok: false, error };
    out.summary = normalizeGzhSummary(out.summary);
    out.tags = out.category = "";
  }
  if (["头条", "百家号"].includes(pt) && !hasNonBlank(out.title) && /\.docx$/i.test(out.file)) out.title = wordTitle(out.file);
  if (pt === "知乎") {
    if (out.zhihuStatement === undefined) out.zhihuStatement = ZHIHU_DEFAULT_STATEMENT;
    const statementError = zhihuStatementError(out.zhihuStatement);
    if (statementError) return { ok: false, error: statementError };
    if (!hasNonBlank(out.file) || !isSupportedArticleFileExt(pt, out.file)) return { ok: false, error: "知乎文章必须通过 --file 提供 .docx 文档" };
    const unsupported = args.find(a => ["--content", "--draft", "--publish-at", "--category", "--tags", "--summary", "--no-cover", "--tt-first", "--tt-sync-micro", "--tt-statement", "--bjh-ai", "--bjh-podcast", "--no-bjh-podcast"].includes(a));
    if (unsupported) return { ok: false, error: "知乎文章不支持 " + unsupported };
    if (covers.length > 1) return { ok: false, error: "知乎文章封面仅支持单张图片" };
    if (out.title != null && zhihuTitleError(out.title)) return { ok: false, error: zhihuTitleError(out.title) };
    if (out.cover && !/\.(jpe?g|png)$/i.test(out.cover)) return { ok: false, error: "知乎封面仅支持 JPG、JPEG、PNG" };
    out.tags = out.category = "";
  }
  if (pt !== "头条" && pt !== "知乎" && (!out.title || !String(out.title).trim())) {
    return { ok: false, error: "缺少 --title（或 -t）文章标题" };
  }
  if (pt === "百家号") {
    try {
      out.title = validateBjhTitle(out.title);
    } catch (error) {
      return { ok: false, error: error.message || String(error) };
    }
    if (!hasNonBlank(out.cover)) {
      return { ok: false, error: "百家号文章封面图片为必选，请使用 --cover 提供封面图片路径" };
    }
    if (args.some((arg) => ["--category", "--tags", "--summary"].includes(arg))) {
      return { ok: false, error: "百家号文章不支持掘金分类、标签或摘要参数" };
    }
    out.tags = out.category = "";
  }

  if (pt === "头条") {
    if (!hasNonBlank(out.file)) return { ok: false, error: "头条文章必须通过 --file 提供 .docx / .pdf / .txt 文档" };
    if (!/\.(docx|pdf|txt)$/i.test(String(out.file).trim())) return { ok: false, error: "头条文档仅支持 .docx / .pdf / .txt；.doc 请先另存为 .docx" };
    if (hasNonBlank(out.content)) return { ok: false, error: "头条文档导入会自动填充标题和正文，请勿同时传 --content" };
    if (args.some(a => ["--category", "--tags", "--summary"].includes(a))) return { ok: false, error: "头条文章不支持掘金元数据参数" };
    out.tags = out.category = "";
  }
  if (["头条", "百家号"].includes(pt)) {
    if (noCover && covers.length) return { ok: false, error: "--no-cover 与 --cover 不能同时使用" };
    if (![0, 1, 3].includes(covers.length)) return { ok: false, error: "请选择 1 或 3 张封面" };
    const coverMode = noCover ? "none" : covers.length === 3 ? "triple" : covers.length ? "single" : "auto";
    out.articleOptions = { covers, coverMode, ...(pt === "头条" ? {
      first: false, syncMicro: false, statements: [], ...ttOptions,
    } : bjhOptions) };
    try {
      // 旧版 TXT / PDF 未传标题时仍由平台识别，导入后再核验长度。
      const legacy = pt === "头条" && /\.(pdf|txt)$/i.test(out.file) && !out.title;
      validateWordTarget(pt, legacy ? "待识别" : out.title, out.articleOptions);
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
  if (!String(out.content || "").trim() && !hasNonBlank(out.file)) {
    return { ok: false, error: "缺少 --content 或 --file（至少提供正文或文章文件路径）" };
  }

  if (out.draft && out.platform === "掘金") {
    return { ok: false, error: "掘金文章发布暂不支持 --draft 草稿模式" };
  }

  if (out.draft && hasNonBlank(out.publishAt)) {
    return { ok: false, error: "--draft 与 --publish-at 不能同时使用" };
  }

  if (hasNonBlank(out.file) && !isSupportedArticleFileExt(out.platform, out.file)) {
    const allowedText =
      out.platform === "掘金"
        ? "掘金文章文件仅支持 .md 或 .txt"
        : out.platform === "公众号"
        ? "公众号文章文件仅支持 .doc 或 .docx"
        : "百家号文章文件仅支持 .md、.txt、.docx 或 .pdf";
    return { ok: false, error: allowedText };
  }

  if (out.show && pt !== "公众号") {
    console.warn("MatrixMedia: CLI publish-article 不显示浏览器窗口，已忽略 --show。");
    out.show = false;
  }

  return { ok: true, value: out };
}

export function publishArticleHelpText() {
  return `
用法: <应用> cli publish-article [选项]

选项:
  -p, --platform <id>   平台：juejin | jj | 掘金 | bjh | baijiahao | 百家号 | tt | toutiao | 头条 | zhihu | 知乎 | gzh | 公众号（默认公开发布）
  -t, --title <text>    文章标题（头条/百家号 DOCX 默认用不含扩展名的文件名；知乎默认识别 Word 标题，可用 -t 覆盖，最多 100 字；公众号默认取文件名，最多 64 字）
      --content <text>  文章正文（百家号仅按段落与本地插图 ![alt](path) 解析，不渲染 Markdown 语法）；与 --file 至少提供一个
  -f, --file <path>     正文文件路径（掘金 .md/.txt，百家号 .md/.txt/.docx/.pdf；头条 .docx/.pdf/.txt，最大 15 MB；知乎 .docx 最大 30 MB；公众号 .doc/.docx 最大 15 MB；百家号 .md 不渲染 Markdown 语法）
      --cover <path>    封面图片路径，三图按顺序重复传三次（百家号必填；知乎可选、公众号必选单张 JPG/PNG）
      --no-cover        头条无封面，不与 --cover 同用
      --gzh-statement <文案>  公众号创作来源，单选，默认「${GZH_DEFAULT_STATEMENT}」
                          ${GZH_STATEMENTS.join("、")}
      --gzh-mass-notify  公众号立即发表时群发通知，默认关闭。次数用完时跳过通知并继续发表
      --zhihu-statement <文案>  知乎创作声明，单选，默认「${ZHIHU_DEFAULT_STATEMENT}」
                          ${ZHIHU_STATEMENTS.join("、")}
      --tt-statement <文案>  头条作品声明，如 引用AI，最多指定一次
      --tt-first        声明头条首发，须符合 72 小时独家要求
      --tt-sync-micro   同步发布微头条
      --bjh-ai          百家号声明采用 AI 生成内容
      --bjh-podcast / --no-bjh-podcast  开启或关闭百家号自动生成播客
      --phone <id>      账号手机号（与 GUI 账号树一致，可与 partition 二选一）
      --partition <p>   完整 session partition，如 persist:13800138000掘金
      --category <name> 分类，默认 "前端"（仅掘金）
      --tags <text>     标签，默认 "前端 Electron"，多个标签用空格分隔（仅掘金）
      --summary <text>  文章摘要（掘金、公众号可选，公众号最多 120 字，留空由微信截取正文开头）
      --publish-at <t>  一次性定时发布，格式 "YYYY-MM-DD HH:mm:ss"
      --draft           仅保存草稿，不公开发布（头条、百家号和公众号；知乎不支持）
      --show            公众号显示微信窗口，便于补充媒体来源或扫码。其他文章平台忽略
      --no-close-window 发布后不自动关窗（仅 GUI 显示窗口时有效）
  -h, --help            显示帮助

示例:
  matrixmedia cli publish-article -p juejin --phone 13800138000 -t "标题" --content "正文"
  matrixmedia cli publish-article -p jj --phone 13800138000 -t "标题" -f ./article.md --tags "前端 Electron"
  matrixmedia cli publish-article -p bjh --phone 13800138000 -t "文章标题" -f ./article.docx --cover ./cover.png --draft
  matrixmedia cli publish-article -p 掘金 --partition persist:13800138000掘金 -t "标题" --content "正文" --publish-at "2026-05-13 10:00:00"
  matrixmedia cli publish-article -p zhihu --phone 13800138000 --file ./article.docx --cover ./cover.png --zhihu-statement "包含 AI 辅助创作 作者对内容负责"
  matrixmedia cli publish-article -p gzh --phone 账号名 -f ./article.docx --cover ./cover.png --draft
  matrixmedia cli publish-article -p tt --phone 13800138000 --file ./article.docx
`.trim();
}

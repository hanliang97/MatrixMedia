"use strict";

import { GZH_DEFAULT_STATEMENT, GZH_STATEMENTS } from "./gzhStatement.js";

export const SUPPORTED_ARTICLE_PLATFORMS = ["掘金", "百家号", "头条", "知乎", "公众号"];

export const ARTICLE_FILE_EXTENSIONS = {
  公众号: [".doc", ".docx"],
  知乎: [".docx"],
  头条: [".docx", ".pdf", ".txt"],
  掘金: [".md", ".txt"],
  百家号: [".md", ".txt", ".docx", ".pdf"],
};

export const DOC_IMPORT_EXTENSIONS = [".docx", ".pdf"];

export const INLINE_IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
];

// 微信标题和摘要共用计数规则。按 Unicode 码点累加，U+0000～U+07FF
// 计半字，其余计一字，最后统一向上取整。换行与浏览器 textarea 一致。
export function gzhTextLength(value) {
  let units = 0;
  for (const ch of String(value ?? "").replace(/\r\n?/g, "\n")) {
    units += ch.codePointAt(0) < 0x800 ? 1 : 2;
  }
  return Math.ceil(units / 2);
}

export const gzhTitleLength = gzhTextLength;
export const GZH_TITLE_MAX_LEN = 64;
export const GZH_SUMMARY_MAX_LEN = 120;

export function normalizeGzhSummary(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim();
}

export function gzhArticleError({ articleFilePath, title, coverPath, summary, gzhStatement = GZH_DEFAULT_STATEMENT } = {}) {
  if (!isSupportedArticleFileExt("公众号", articleFilePath)) return "公众号文章请选择 .doc 或 .docx 文档";
  if (!String(title || "").trim() || /[\r\n]/.test(title) || gzhTitleLength(title) > GZH_TITLE_MAX_LEN) {
    return "公众号文章标题须为单行文本，不能为空，最多 64 字";
  }
  if (!String(coverPath || "").trim()) return "公众号文章必须选择一张封面图片";
  if (!/\.(jpe?g|png)$/i.test(coverPath)) return "公众号封面仅支持 JPG、JPEG、PNG";
  if (summary != null && typeof summary !== "string") return "公众号摘要必须为文本";
  if (gzhTextLength(summary) > GZH_SUMMARY_MAX_LEN) return "公众号摘要最多 120 字";
  if (!GZH_STATEMENTS.includes(gzhStatement)) return "公众号创作来源请选择以下一项：" + GZH_STATEMENTS.join("、");
  return "";
}

export const ZHIHU_TITLE_MAX_LEN = 100;
export function zhihuTitleError(value) {
  const title = String(value || "").trim();
  if (!title) return "无法识别知乎文章标题，请手动填写标题";
  if (/[\r\n]/.test(title)) return "知乎文章标题不能包含换行";
  if (Array.from(title).length > ZHIHU_TITLE_MAX_LEN) return "知乎文章标题最多 100 字，请修改后再发布";
  return "";
}

export const BJH_TITLE_MIN_LEN = 2;
export const BJH_TITLE_MAX_LEN = 64;

// 头条号与百家号标题计数规则一致：ASCII 英文字母和数字按半字计算，
// 其他 Unicode 字符（包括中文标点）按一字计算。
export function countArticleTitleLength(title) {
  let halfUnits = 0;
  for (const character of String(title || "").trim()) {
    halfUnits += /^[A-Za-z0-9]$/.test(character) ? 1 : 2;
  }
  return halfUnits / 2;
}

export function isSupportedArticlePlatform(platform) {
  return SUPPORTED_ARTICLE_PLATFORMS.includes(String(platform || "").trim());
}

export function resolveArticleUploadUrl(platform, cfg) {
  if (!cfg || typeof cfg !== "object") return "";
  return String(cfg.articleUpload || cfg.upload || "").trim();
}

export function normalizeArticleMetadata(platform, metadata = {}) {
  const pt = String(platform || "").trim();
  if (pt !== "掘金") {
    return { category: "", tags: "", summary: pt === "公众号" ? normalizeGzhSummary(metadata?.summary) : "" };
  }

  const safeMetadata = metadata && typeof metadata === "object" ? metadata : {};
  return {
    category: String(safeMetadata.category || "").trim() || "前端",
    tags:
      safeMetadata.tags == null
        ? "前端 Electron"
        : String(safeMetadata.tags).trim(),
    summary: String(safeMetadata.summary || "").trim(),
  };
}

export function getFileExtension(filePath) {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const normalized = raw.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return "";
  return base.slice(dotIdx).toLowerCase();
}

export function isSupportedArticleFileExt(platform, filePath) {
  const allowed = ARTICLE_FILE_EXTENSIONS[String(platform || "").trim()];
  if (!allowed) return false;
  const ext = getFileExtension(filePath);
  return allowed.includes(ext);
}

export function isDocumentImportFile(filePath) {
  return DOC_IMPORT_EXTENSIONS.includes(getFileExtension(filePath));
}

export function hasDocumentContentConflict(platforms, content, filePath) {
  const list = Array.isArray(platforms) ? platforms : [platforms];
  const hasBjh = list.some((p) => String(p || "").trim() === "百家号");
  return (
    hasBjh &&
    Boolean(String(content || "").trim()) &&
    isDocumentImportFile(filePath)
  );
}

export function stripLeadingMarkdownH1(rawText) {
  const normalized = String(rawText || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (/^#\s+.+/.test(lines[0] || "")) {
    lines.shift();
    while (lines.length > 0 && lines[0].trim() === "") {
      lines.shift();
    }
    return lines.join("\n");
  }
  return normalized;
}

export function parseArticleBlocks(rawText, resolvePathFn) {
  const text = String(rawText || "").replace(/\r\n/g, "\n");
  const blocks = [];
  // 路径分支：允许一层配对的圆括号，避免 `![示例](./图(1).png)` 被截成 `./图(1`
  // 结构保持原样（alt / <...> 路径 / 裸路径 / 可选 title），捕获组索引不变。
  // 收尾的 `)` 仍由外层 `\)` 匹配，title 语法不受影响。
  const ATOM = "[^\\s()\\r\\n]|\\([^\\s()\\r\\n]*\\)";
  const ATOM_IN_BRACKETS = "[^()\\r\\n]|\\([^()\\r\\n]*\\)";
  const imgRe = new RegExp(
    "!\\[([^\\]\\r\\n]*)\\]\\(\\s*(?:<((?:" + ATOM_IN_BRACKETS + ")+)>|((?:" + ATOM + ")+))" +
    "(?:\\s+(?:\"[^\"\\r\\n]*\"|'[^'\\r\\n]*'))?\\s*\\)",
    "g"
  );
  let lastIndex = 0;
  let match;

  while ((match = imgRe.exec(text)) !== null) {
    const before = text.slice(lastIndex, match.index).trim();
    if (before) {
      blocks.push({ type: "text", text: before });
    }
    const alt = String(match[1] || "").trim();
    const rawSrc = String(match[2] || match[3] || "").trim();
    const isRemote = /^https?:\/\//i.test(rawSrc);
    const resolvedPath = isRemote
      ? rawSrc
      : typeof resolvePathFn === "function"
      ? resolvePathFn(rawSrc)
      : rawSrc;
    blocks.push({
      type: "image",
      alt,
      rawSrc,
      resolvedPath,
      isRemote,
    });
    lastIndex = match.index + match[0].length;
  }

  const tail = text.slice(lastIndex).trim();
  if (tail) {
    blocks.push({ type: "text", text: tail });
  }
  return blocks;
}

export function validateLocalArticleImages(blocks, existsFn) {
  const list = Array.isArray(blocks) ? blocks : [];
  for (const block of list) {
    if (!block || block.type !== "image" || block.isRemote) continue;
    const ext = getFileExtension(block.resolvedPath);
    if (!INLINE_IMAGE_EXTENSIONS.includes(ext)) {
      throw new Error(
        `不支持的正文图片格式（${ext || "无扩展名"}）: ${block.resolvedPath}`
      );
    }
    if (typeof existsFn === "function" && !existsFn(block.resolvedPath)) {
      throw new Error(`正文插图文件不存在: ${block.resolvedPath}`);
    }
  }
}

export function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function textBlockToParagraphHtml(text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((para) => {
      const inner = escapeHtml(para.trim()).replace(/\n/g, "<br>");
      return inner ? `<p>${inner}</p>` : "";
    })
    .filter(Boolean)
    .join("");
}

export function validateBjhTitle(title) {
  const trimmed = String(title || "").trim();
  if (!trimmed) {
    throw new Error("请填写文章标题");
  }
  const length = countArticleTitleLength(trimmed);
  if (length < BJH_TITLE_MIN_LEN || length > BJH_TITLE_MAX_LEN) {
    throw new Error(
      `百家号文章标题长度需在 ${BJH_TITLE_MIN_LEN}-${BJH_TITLE_MAX_LEN} 字之间（当前 ${length} 字）`
    );
  }
  return trimmed;
}

export function getBjhArticleTitle(data) {
  const article = (data && data.data) || {};
  const candidates = [article.title, article.bt1, data && data.bt];
  for (const candidate of candidates) {
    const title = String(candidate || "").trim();
    if (title) return title;
  }
  return "";
}

export function getBjhArticleCoverPath(data) {
  const article = (data && data.data) || {};
  const candidates = [article.coverPath, data && data.coverPath];
  for (const candidate of candidates) {
    const coverPath = String(candidate || "").trim();
    if (coverPath) return coverPath;
  }
  return "";
}

export function formatMarkdownImageInsert(imagePath) {
  const trimmed = String(imagePath || "").trim();
  if (!trimmed) return "";
  const wrapped = /[\s()]/.test(trimmed) ? `<${trimmed}>` : trimmed;
  return `\n![图片](${wrapped})\n`;
}

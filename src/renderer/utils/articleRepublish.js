import { normalizeArticleMetadata } from "../../shared/articleContent.js";
import path from "path";
import { fileURLToPath } from "url";
import { recordZhihuStatement } from "../../shared/zhihuStatement.js";
import { GZH_DEFAULT_STATEMENT, recordGzhStatement, recordGzhMassNotify } from "../../shared/gzhStatement.js";

export function parseArticleTags(raw) {
  return String(raw || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

// 旧记录也可能保留 file URL。相对封面以文档所在目录为准，不随启动目录变化。
export function articleAssetPath(value, documentPath = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (/^file:\/\//i.test(raw)) {
    try {
      return fileURLToPath(raw);
    } catch (_) {
      return "";
    }
  }
  return documentPath ? path.resolve(path.dirname(documentPath), raw) : path.resolve(raw);
}

export function articleDocumentPath(record = {}) {
  return articleAssetPath(record.articleFilePath ?? record.data?.articleFilePath ?? record.filePath);
}

export function buildArticleRepublishState(record = {}) {
  const platform = record.pt || "掘金";
  const data = record.data || {};
  const articleFilePath = articleDocumentPath(record);
  const metadata = normalizeArticleMetadata(platform, {
    category: record.category,
    tags: record.bq || record.tags || "前端 Electron",
    summary: record.summary,
  });
  return {
    articleFilePath,
    coverPath: articleAssetPath(record.coverPath ?? data.coverPath, articleFilePath),
    ...(platform === "知乎" ? { zhihuStatement: recordZhihuStatement(record) } : {}),
    ...(platform === "公众号" ? {
      gzhStatement: recordGzhStatement(record) || GZH_DEFAULT_STATEMENT,
      gzhMassNotify: recordGzhMassNotify(record),
    } : {}),
    form: {
      title: (record.bt || record.title || record.textOtherName || record.bookName || "").trim(),
      content: record.content ?? data.content ?? "",
      category: metadata.category,
      summary: metadata.summary,
    },
    tags: parseArticleTags(metadata.tags),
  };
}

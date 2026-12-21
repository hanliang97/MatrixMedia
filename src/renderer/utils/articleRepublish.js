import { normalizeArticleMetadata } from "../../shared/articleContent.js";
import { recordZhihuStatement } from "../../shared/zhihuStatement.js";

export function parseArticleTags(raw) {
  return String(raw || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function buildArticleRepublishState(record = {}) {
  const platform = record.pt || "掘金";
  const metadata = normalizeArticleMetadata(platform, {
    category: record.category,
    tags: record.bq || record.tags || "前端 Electron",
    summary: record.summary,
  });
  return {
    articleFilePath: record.articleFilePath || "",
    coverPath: record.coverPath || "",
    ...(platform === "知乎" ? { zhihuStatement: recordZhihuStatement(record) } : {}),
    form: {
      title: (record.bt || record.title || record.textOtherName || record.bookName || "").trim(),
      content: record.content || "",
      category: metadata.category,
      summary: metadata.summary,
    },
    tags: parseArticleTags(metadata.tags),
  };
}

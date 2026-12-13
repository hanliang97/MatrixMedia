import fs from "fs";
import path from "path";

const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
const ALLOWED_DOCUMENT_EXTENSIONS = new Set([".docx", ".pdf", ".txt"]);

export function validateToutiaoArticleFile(filePath) {
  const absolutePath = path.resolve(String(filePath || ""));
  const ext = path.extname(absolutePath).toLowerCase();
  if (!ALLOWED_DOCUMENT_EXTENSIONS.has(ext)) {
    return { ok: false, message: "头条文档仅支持 .docx / .pdf / .txt；.doc 请先另存为 .docx" };
  }
  let stat;
  try {
    stat = fs.statSync(absolutePath);
  } catch (_) {
    return { ok: false, message: `头条文章文档不存在: ${absolutePath}` };
  }
  if (!stat.isFile()) return { ok: false, message: "头条文章文档路径必须是文件" };
  if (stat.size > MAX_DOCUMENT_BYTES) {
    return { ok: false, message: "头条文档最大支持 15 MB，请压缩或拆分文档后重试" };
  }
  if (stat.size <= 0) return { ok: false, message: "头条文章文档为空" };
  return { ok: true, filePath: absolutePath, size: stat.size };
}

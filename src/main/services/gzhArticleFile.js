import fs from "fs";
import os from "os";
import path from "path";
import AdmZip from "adm-zip";
import { gzhArticleError } from "../../shared/articleContent.js";
import { readBjhCoverImageDimensions } from "../../shared/bjhCoverImage.js";

function fileSize(filePath, label) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    fs.accessSync(filePath, fs.constants.R_OK);
  } catch (_) {
    throw new Error(label + "不存在或无法读取");
  }
  if (!stat.isFile() || !stat.size) throw new Error(label + "为空或不是文件");
  return stat.size;
}

export function validateGzhDocument(filePath) {
  if (!/\.docx?$/i.test(filePath)) throw new Error("公众号仅支持 .doc 或 .docx 文档");
  if (fileSize(filePath, "公众号文档") > 15 * 1024 * 1024) throw new Error("公众号文档最大支持 15 MB");
  const bytes = fs.readFileSync(filePath);
  if (/\.docx$/i.test(filePath)) {
    try {
      const doc = new AdmZip(bytes).getEntry("word/document.xml");
      if (!doc || !doc.header.size) throw new Error();
    } catch (_) {
      throw new Error("无法读取公众号 DOCX，请检查文档是否损坏或加密");
    }
  } else if (bytes.subarray(0, 8).toString("hex") !== "d0cf11e0a1b11ae1") {
    throw new Error("无法识别 DOC 文件，请用 Word 另存为 .docx 后重试");
  }
}

export function validateGzhCover(filePath) {
  if (!/\.(jpe?g|png)$/i.test(filePath)) throw new Error("公众号封面仅支持 JPG、JPEG、PNG");
  const size = fileSize(filePath, "公众号封面");
  const header = Buffer.alloc(Math.min(size, 1024 * 1024));
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const dimensions = readBjhCoverImageDimensions(header, filePath);
  if (!dimensions?.width || !dimensions.height) throw new Error("无法识别公众号封面，请检查图片格式");
}

export function validateGzhArticle(article) {
  const error = gzhArticleError(article);
  if (error) throw new Error(error);
  if (String(article.content || "").trim() || article.articleOptions) throw new Error("公众号仅支持 Word 正文和单张封面");
  validateGzhDocument(article.articleFilePath);
  validateGzhCover(article.coverPath);
}

// 公众号图片库会保留上次的图片。用本次上传独有的短文件名定位，避免误选同名旧封面。
export async function withGzhCover(filePath, upload) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "mm-gzh-"));
  try {
    const copy = path.join(dir, path.basename(dir) + path.extname(filePath).toLowerCase());
    await fs.promises.copyFile(filePath, copy);
    return await upload(copy);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

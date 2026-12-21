import fs from "fs";
import os from "os";
import path from "path";
import AdmZip from "adm-zip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { zhihuTitleError, ZHIHU_TITLE_MAX_LEN } from "../../shared/articleContent.js";
import { ZHIHU_DEFAULT_STATEMENT, zhihuStatementError } from "../../shared/zhihuStatement.js";

const MAX_BYTES = 30 * 1024 * 1024;
const DOCUMENT = "word/document.xml";
const STYLES = "word/styles.xml";

function checkFile(file, label) {
  let stat;
  try { stat = fs.statSync(file); } catch (_) { throw new Error(`${label}不存在或无法读取`); }
  if (!stat.isFile() || !stat.size) throw new Error(`${label}为空或不是文件`);
  return stat.size;
}

function readXml(zip, name) {
  const entry = zip.getEntry(name);
  if (!entry || entry.header.size > 16 * 1024 * 1024) throw new Error(`文档缺少 ${name} 或内容过大`);
  const xml = entry.getData().toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("不支持此 Word 文档结构");
  let invalid = false;
  const doc = new DOMParser({ errorHandler: () => { invalid = true; } }).parseFromString(xml, "application/xml");
  if (invalid || !doc || !doc.documentElement) throw new Error("Word 文档 XML 解析失败");
  return doc;
}

function elements(node, name) {
  return Array.from(node.getElementsByTagNameNS(node.ownerDocument.documentElement.namespaceURI, name));
}

function attr(node, key) {
  return node && node.getAttributeNS(node.namespaceURI, key) || "";
}

function styleNames(zip) {
  const names = new Map();
  if (zip.getEntry(STYLES)) {
    const styles = readXml(zip, STYLES).documentElement;
    for (const style of elements(styles, "style")) {
      names.set(attr(style, "styleId"), attr(elements(style, "name")[0], "val"));
    }
  }
  return names;
}

function paragraphText(p) {
  return elements(p, "t").map(t => t.textContent).join("").trim();
}

function hasMedia(p) {
  return ["drawing", "pict", "object"].some(tag => elements(p, tag).length);
}

// 只考虑文首的独立段落。标题可由多个 run 组成，不能按第一个 w:t 截断。
function findTitle(body, styles) {
  const blocks = Array.from(body.childNodes).filter(node => node.nodeType === 1);
  const candidates = [];
  for (const p of blocks) {
    if (p.localName !== "p") break;
    const text = paragraphText(p);
    if (!text) continue;
    if (hasMedia(p) || ["br", "hyperlink", "fldChar", "sectPr", "numPr", "footnoteReference"].some(t => elements(p, t).length)) break;
    const id = attr(elements(p, "pStyle")[0], "val");
    const name = (styles.get(id) || id).replace(/\s/g, "").toLowerCase();
    const rank = /^(title|标题)$/.test(name) ? 1 : /^(heading1|标题1)$/.test(name) ? 2 : 3;
    if (rank === 3) {
      // 普通正文、列表和长段落不当作标题删除。单段文章可手填标题后原样导入。
      if (candidates.length || /^(heading|标题)\d/.test(name) || /[。；;]$/.test(text) ||
          Array.from(text).length > ZHIHU_TITLE_MAX_LEN) break;
      if (!blocks.some(other => other !== p && (paragraphText(other) || hasMedia(other)))) break;
    }
    candidates.push({ p, text, rank });
    // 只比较文首相邻的两个候选，遇到正文就停止，不能向后搜索章节名。
    if (rank === 1 || candidates.length >= 2) break;
  }
  return candidates.sort((a, b) => a.rank - b.rank)[0];
}

function readWord(filePath) {
  if (!/\.docx$/i.test(filePath)) throw new Error("知乎文章仅支持 .docx 文件");
  if (checkFile(filePath, "知乎文档") > MAX_BYTES) throw new Error("知乎文档最大支持 30 MB");
  let zip, doc, body, title;
  try {
    zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    if (entries.length > 5000 || entries.reduce((sum, e) => sum + e.header.size, 0) > 150 * 1024 * 1024) {
      throw new Error("解压内容过大");
    }
    doc = readXml(zip, DOCUMENT);
    body = elements(doc.documentElement, "body")[0];
    if (!body) throw new Error("缺少正文");
    title = findTitle(body, styleNames(zip));
  } catch (err) {
    throw new Error(`无法读取知乎 DOCX，请检查文档是否损坏或加密（${err.message}）`);
  }
  if (title) body.removeChild(title.p);
  if (!paragraphText(body) && !hasMedia(body)) {
    throw new Error(title ? "去除文首标题后正文为空，请补充正文" : "知乎文档正文为空，请补充正文");
  }
  return { zip, doc, sourceTitle: title ? title.text : "", removed: !!title };
}

export function inspectZhihuFile(filePath) {
  const sourceTitle = readWord(filePath).sourceTitle;
  const fileTitle = path.basename(filePath, path.extname(filePath)).trim();
  return { filePath, title: sourceTitle, sourceTitle, suggestedTitle: sourceTitle || fileTitle };
}

export function checkZhihuCover(filePath) {
  if (!filePath) return;
  if (!/\.(jpe?g|png)$/i.test(filePath)) throw new Error("知乎封面仅支持 JPG、JPEG、PNG");
  checkFile(filePath, "知乎封面");
  const header = Buffer.alloc(8);
  const fd = fs.openSync(filePath, "r");
  try { fs.readSync(fd, header, 0, header.length, 0); } finally { fs.closeSync(fd); }
  const valid = /\.png$/i.test(filePath) ? header.toString("hex") === "89504e470d0a1a0a" : header.toString("hex", 0, 3) === "ffd8ff";
  if (!valid) throw new Error("知乎封面内容与图片格式不匹配");
}

function validateFields(data, sourceTitle, fileTitle) {
  if (data.sourceTitle != null && data.sourceTitle !== sourceTitle) {
    throw new Error("所选文档的原始标题已变化，请重新选择文档并确认标题");
  }
  const finalTitle = String(data.title || sourceTitle || fileTitle).trim();
  const { zhihuStatement = ZHIHU_DEFAULT_STATEMENT } = data;
  const error = zhihuTitleError(finalTitle) || zhihuStatementError(zhihuStatement);
  if (error) throw new Error(error);
  checkZhihuCover(data.coverPath);
  return finalTitle;
}

export function validateZhihuArticle(data) {
  const inspected = inspectZhihuFile(data.articleFilePath);
  const title = validateFields(data, inspected.sourceTitle, inspected.suggestedTitle);
  return { title, sourceTitle: inspected.sourceTitle };
}

// 每个任务独占临时副本。只替换 document.xml，保留原图、关系、段落样式及原文件。
export async function withZhihuDocument(data, upload) {
  const { articleFilePath } = data;
  const { zip, doc, sourceTitle, removed } = readWord(articleFilePath);
  const fileTitle = path.basename(articleFilePath, path.extname(articleFilePath)).trim();
  const title = validateFields(data, sourceTitle, fileTitle);
  if (!removed) return upload(articleFilePath, title);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "matrix-zhihu-"));
  const temp = path.join(dir, "article.docx");
  try {
    zip.updateFile(DOCUMENT, Buffer.from(new XMLSerializer().serializeToString(doc)));
    zip.writeZip(temp);
    if (checkFile(temp, "知乎文档") > MAX_BYTES) throw new Error("去除标题后的知乎文档超过 30 MB");
    return await upload(temp, title);
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmdirSync(dir);
  }
}

import fs from "fs";
import path from "path";
import { validateToutiaoArticleFile } from "./toutiaoArticleFile.js";

// 文件替换、同步或短暂占用期间，第一次查询可能拿不到有效大小。
// 只重试文件读取检查，不重试提交或上传。
export async function checkArticleAsset(file, label) {
  if (!file) return `请重新选择${label}`;
  let reason;
  for (const delay of [0, 100, 300]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) return `请选择有效的${label}文件。`;
      if (stat.size > 0) {
        await fs.promises.access(file, fs.constants.R_OK);
        return "";
      }
      reason = "为空";
    } catch (error) {
      reason = error.code === "ENOENT" ? "不存在" : `无法读取（${error.code || "未知错误"}）`;
    }
  }
  return `${label}${reason}，请检查或重新选择「${path.basename(file)}」。`;
}

export async function checkWordFiles(file, targets) {
  if (!/\.docx$/i.test(file)) return "请选择 .docx 文档";
  const error = await checkArticleAsset(file, "文章文档");
  if (error) return error;
  for (const target of targets) {
    if (target.pt === "头条") {
      const doc = validateToutiaoArticleFile(file);
      if (!doc.ok) return doc.message.replace(file, () => path.basename(file));
    }
    for (const [index, image] of target.covers.entries()) {
      const issue = await checkArticleAsset(image, `${target.pt}第 ${index + 1} 张封面`);
      if (issue) return issue;
    }
  }
  return "";
}

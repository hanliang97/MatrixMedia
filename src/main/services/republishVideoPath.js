import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// 同一组里各平台可能分别重选过文件。优先检查明确的绝对路径，
// 旧记录中的相对路径最后再试，不能把展示用的文件名当作路径。
export async function resolveRepublishVideo(paths) {
  const absolute = new Set();
  const relative = new Set();
  for (const value of paths) {
    if (typeof value !== "string" || !value.trim() || /^https?:\/\//i.test(value)) continue;
    try {
      const local = /^file:\/\//i.test(value) ? fileURLToPath(value) : value;
      const candidates = path.isAbsolute(local) ? absolute : relative;
      candidates.add(path.resolve(local));
    } catch (_) {
      // 损坏的 file URL 不影响同组其他记录。
    }
  }

  const candidates = new Set([...absolute, ...relative]);
  for (const filePath of candidates) {
    try {
      if ((await fs.promises.stat(filePath)).isFile()) return { filePath };
    } catch (_) {
      // 文件移动或目录暂时不可访问，继续检查下一条。
    }
  }
  return { filePath: "", missingPath: candidates.values().next().value || "" };
}

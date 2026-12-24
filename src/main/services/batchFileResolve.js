"use strict";

/**
 * 目录批量发布的文件名解析（#188）：
 *  把表格里写的「文件名主干（可带扩展名）」解析成磁盘上的真实视频文件。
 *
 * 修复前的问题：resolveBatchFiles 把目录里所有条目（子目录、封面图 jpg/png、
 * 视频）都收进 indexByStem 且只保留第一个，于是：
 *  - 表格写「夏日」可能匹配到封面 夏日.jpg 而不是视频 夏日.mov；
 *  - 存在 夏日/ 目录且 夏日 恰好排在 夏日.mp4 前面时匹配到目录，返回一个
 *    打不开的「文件路径」；
 *  - readdir 的返回顺序不受保证，同名主干有多个视频时结果漂移。
 *
 * 新规则：
 *  - 主干索引只收「视频文件」（扩展名白名单，见 shared/videoExtensions.js），
 *    跳过子目录和图片（jpg/png/jpeg/webp/bmp/gif 等）；
 *  - 同名主干有多个视频时保持确定性：按「原名小写字典序最小」挑选，不依赖
 *    readdir 返回顺序；
 *  - 命中顺序仍是「全名（忽略大小写/不可见字符）→ 主干」：
 *    写了完整文件名直接精确命中（含 .MP4 大小写差异）；只写主干或扩展名对
 *    不上磁盘大小时，用主干找唯一的视频文件。
 */

import fs from "fs";
import path from "path";
import { VIDEO_EXTENSIONS } from "../../shared/videoExtensions.js";

/** 归一文件名：去不可见字符/换行、trim、统一小写（与旧 resolveBatchFiles 一致） */
export function normalizeFileName(s) {
  return String(s || "")
    .replace(/[﻿​‌‍ ]/g, "")
    .replace(/[\r\n\t]/g, "")
    .trim()
    .toLowerCase();
}

/** 取文件名主干（去掉最后一个 .ext） */
export function stemOf(name) {
  return String(name).replace(/\.[^/.]+$/, "");
}

/** 取小写扩展名（含点；无扩展名返回空串） */
export function extOf(name) {
  const m = /\.([^/.]+)$/.exec(String(name));
  return m ? "." + m[1].toLowerCase() : "";
}

/**
 * 为一批表格文件名解析磁盘上的真实视频文件。
 * @param {string} dirPath 视频目录（绝对路径）
 * @param {string[]} fileNames 表格里的文件名（可能只写主干，可能带扩展名）
 * @returns {{error?: string, results?: Array<{fileName, matchedFileName,
 *            resolvedPath, exists}>}}
 */
export function resolveBatchFilesSync(dirPath, fileNames) {
  if (!dirPath) return { error: "缺少目录路径" };
  if (!fs.existsSync(dirPath)) return { error: "目录不存在: " + dirPath };
  const names = Array.isArray(fileNames) ? fileNames : [];

  const entries = fs.readdirSync(dirPath);
  const indexByName = new Map(); // 全名（含扩展名，归一后）-> 实际文件名
  const videosByStem = new Map(); // 主干（归一后）-> 该主干下所有视频文件名
  for (const entry of entries) {
    try {
      if (fs.statSync(path.join(dirPath, entry)).isDirectory()) continue;
    } catch (_) {
      continue; // 读不到的条目（符号链接坏掉等）按文件对待，交给扩展名白名单过滤
    }
    indexByName.set(normalizeFileName(entry), entry);
    const ext = extOf(entry);
    if (!VIDEO_EXTENSIONS.has(ext)) continue; // 图片、非视频一律不进主干索引
    const stem = normalizeFileName(stemOf(entry));
    if (!videosByStem.has(stem)) videosByStem.set(stem, []);
    videosByStem.get(stem).push(entry);
  }

  const results = names.map((rawName) => {
    const fileName = normalizeFileName(rawName);
    let matched;
    if (indexByName.has(fileName)) {
      matched = indexByName.get(fileName);
    } else {
      const stem = normalizeFileName(stemOf(rawName));
      const candidates = videosByStem.get(stem);
      if (candidates && candidates.length) {
        // 同名主干有多个视频时选「原名小写字典序最小」，保证结果确定（#188）
        matched = candidates.slice().sort((a, b) =>
          String(a).localeCompare(String(b))
        )[0];
      }
    }
    if (matched) {
      return {
        fileName: rawName,
        matchedFileName: matched,
        resolvedPath: path.join(dirPath, matched),
        exists: true,
      };
    }
    return {
      fileName: rawName,
      matchedFileName: "",
      resolvedPath: path.join(dirPath, rawName),
      exists: false,
    };
  });
  return { ok: true, results };
}
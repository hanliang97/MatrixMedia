"use strict";

/**
 * 应用内「视频文件」扩展名白名单（小写、带点）的唯一真源。
 * 复用方：
 *  - src/main/services/resolvePublishFile.js —— 远程视频落盘时的容器归一（#35）
 *  - src/main/services/batchFileResolve.js —— 目录批量发布文件名解析（#188）
 * 加新容器扩展名（如 .ts）时只改这里，两侧自动同步。
 */
export const VIDEO_EXTENSIONS = new Set([
  ".mp4",
  ".mov",
  ".mkv",
  ".avi",
  ".webm",
  ".m4v",
  ".flv",
  ".wmv",
]);
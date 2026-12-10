import { pathToFileURL } from "url";

export function getLocalVideoUrl(filePath) {
  return filePath ? pathToFileURL(filePath).href : "";
}

export async function getVideoThumbnail(filePath, nativeImage) {
  if (typeof nativeImage.createThumbnailFromPath !== "function") return "";
  try {
    // 请求两倍于 112px 方块的系统缩略图，供高分屏显示。
    const image = await nativeImage.createThumbnailFromPath(filePath, {
      width: 224,
      height: 224,
    });
    return image.isEmpty() ? "" : image.toDataURL();
  } catch {
    // 文件已移动或系统没有对应的缩略图处理程序时，界面使用视频图标。
    return "";
  }
}

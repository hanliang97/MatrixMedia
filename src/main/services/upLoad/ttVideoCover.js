import fs from "fs";
import path from "path";
import { normalizeCoverForUpload } from "../coverCompat.js";

// 页面函数由 Puppeteer 序列化，在可见的封面弹窗中查找。图片 input 本身通常隐藏。
function findUploadControl(allowTab) {
  const dialog = [...document.querySelectorAll(".Dialog-container .m-poster-upgrade")]
    .find(el => el.getClientRects().length && getComputedStyle(el).visibility === "visible");
  if (!dialog) return false;
  const input = [...dialog.querySelectorAll('input[type="file"]:enabled')].find(el => {
    const accept = el.accept.trim();
    return !accept || (!/video/i.test(accept) && /image\/|\.(?:png|jpe?g|webp)\b/i.test(accept));
  });
  if (input) return input;
  if (!allowTab) return false;
  // 新版使用 ul.header > li 作为「封面截取 / 本地上传」选项卡。
  const controls = dialog.querySelectorAll(
    'ul.header > li, [role="tab"], button, [role="button"], span, div, a, label'
  );
  return [...controls].find(el =>
    /^(本地上传|上传封面|上传图片)$/.test(el.textContent.replace(/\s+/g, "")) &&
    el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility === "visible" &&
    !el.closest('[disabled], [aria-disabled="true"]')
  ) || false;
}

// 新版选图直接进入编辑器。上传区域仍在时，「下一步」可能还属于截帧页，不能点击。
function findEditorAction(allowNext, allowClip) {
  const visible = el => el && el.offsetWidth && el.offsetHeight &&
    getComputedStyle(el).visibility === "visible";
  const ready = el => visible(el) &&
    !el.matches('.cannot-click, :disabled, [aria-disabled="true"]');
  const dialog = [...document.querySelectorAll(".Dialog-container .m-poster-upgrade")].find(visible);
  if (!dialog) return false;
  const editor = dialog.querySelector(".base-content-wrap");
  if (!visible(editor)) {
    if (!allowNext || dialog.querySelector(".xigua-upload-poster-trigger")) return false;
    return [...dialog.querySelectorAll(".footer .m-button")].find(el =>
      ready(el) && el.textContent.trim() === "下一步"
    ) || false;
  }
  const clip = editor.querySelector(".clip-btn");
  if (visible(clip)) return allowClip && ready(clip) ? clip : false;
  // 等待画布或图片预览。未进入裁剪模式时「完成裁剪」隐藏，可直接确认。
  const preview = [...editor.querySelectorAll("canvas, img, .bg, .preview")].some(el => {
    if (!visible(el)) return false;
    if (el.tagName === "CANVAS") return el.width && el.height;
    if (el.tagName === "IMG") return el.naturalWidth > 0;
    return getComputedStyle(el).backgroundImage.includes("url(");
  });
  const sure = editor.querySelector(".btn-sure");
  return preview && ready(sure) && /^(确定|确认)$/.test(sure.textContent.trim()) ? sure : false;
}

// 二次确认可能省略。只处理封面编辑完成提示，不触碰其他弹窗。
function confirmEditorOrClosed() {
  const visible = el => el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility === "visible";
  for (const modal of document.querySelectorAll(".Dialog-container .m-dialog-edit")) {
    if (!visible(modal) || !modal.textContent.includes("是否确定完成")) continue;
    const button = modal.querySelector(".footer .m-button.red");
    if (!button || !visible(button) || button.textContent.trim() !== "确定" ||
        button.matches(':disabled, .cannot-click, [aria-disabled="true"]')) return false;
    button.click();
    return true;
  }
  return ![...document.querySelectorAll(".Dialog-container .m-poster-upgrade")].some(visible);
}

// 确认后 .fake-upload-trigger 会被 .bg 替换，不能再从原入口向上查找。
function readCoverSlot(previous) {
  const visible = el => el.offsetWidth && el.offsetHeight && getComputedStyle(el).visibility === "visible";
  if (previous !== undefined && [...document.querySelectorAll(
    ".Dialog-container .m-poster-upgrade, .Dialog-container .m-dialog-edit"
  )].some(visible)) return false;
  const slot = [...document.querySelectorAll(".xigua-poster-editor, .form-item-poster")]
    .find(el => !el.closest(".Dialog-container") && visible(el));
  const bg = slot?.querySelector(".bg");
  const image = slot?.querySelector("img");
  const url = bg && visible(bg) && getComputedStyle(bg).backgroundImage.includes("url(")
    ? getComputedStyle(bg).backgroundImage : (image && visible(image) && image.src) || "";
  return previous === undefined ? url : Boolean(url && url !== previous);
}

export async function setToutiaoVideoCover(page, file, horizontal, stage, timeout = 30000) {
  stage("上传自定义封面");
  if (!fs.existsSync(file)) throw new Error(`封面文件不存在: ${file}`);
  const before = await page.evaluate(readCoverSlot);
  const upload = await normalizeCoverForUpload(file, horizontal ? { width: 1920, height: 1080 } : {});
  const wait = (fn, ...args) => page.waitForFunction(fn, { timeout, polling: 200 }, ...args);
  let control = await wait(findUploadControl, true);
  if (await control.evaluate(el => el.tagName !== "INPUT")) {
    await control.evaluate(el => el.click());
    await control.dispose();
    stage("等待封面图片输入框");
    control = await wait(findUploadControl, false);
  }
  const direct = await control.evaluate(el => Boolean(el.closest(".xigua-upload-poster-trigger")));
  await control.asElement().uploadFile(path.resolve(upload));
  await control.dispose();
  console.log("[tt] 自定义封面文件已注入上传区");

  stage("等待自定义封面编辑器");
  let allowNext = !direct, allowClip = true;
  while (true) {
    const action = await wait(findEditorAction, allowNext, allowClip);
    const kind = await action.evaluate(el => {
      el.click();
      return el.classList.contains("btn-sure") ? "confirm" :
        el.classList.contains("clip-btn") ? "clip" : "next";
    });
    await action.dispose();
    if (kind === "confirm") break;
    allowNext = false;
    if (kind === "clip") allowClip = false;
  }
  stage("确认自定义封面");
  await wait(confirmEditorOrClosed);
  stage("校验封面已生效");
  await wait(readCoverSlot, before);
  console.log("[tt] 自定义封面已设置并校验通过，弹窗已关闭且封面槽图片已更新");
}

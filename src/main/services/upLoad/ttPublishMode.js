// 在页面内一次完成确认和点击。草稿入口缺失、不可用或文案不明确时直接停止。
function clickToutiaoDraftButton(collection) {
  const footer = document.querySelector(".video-batch-footer");
  if (!footer) return false;
  const candidates = footer.querySelectorAll('button, [role="button"], .m-button, .draft');
  for (const button of candidates) {
    const text = String(button.innerText || "").replace(/\s+/g, "");
    if (text !== "存草稿" && text !== "保存草稿") continue;
    if (button.closest('.submit, .timer, .cannot-click, [disabled], [aria-disabled="true"]')) continue;
    const rect = button.getBoundingClientRect();
    const style = window.getComputedStyle(button);
    if (!rect.width || !rect.height || style.visibility !== "visible" ||
        style.display === "none" || style.pointerEvents === "none") continue;
    // 与点击在同一页面任务内核对，防止草稿保存时合集已经被清空。
    if (collection) {
      const field = document.querySelector(collection.field);
      if (!field?.getClientRects().length || field.innerText.trim() !== collection.text ||
          (field.querySelector("[title]")?.title || "") !== collection.title) {
        throw new Error("头条合集回读已变化，已中止提交");
      }
    }
    button.click();
    return true;
  }
  return false;
}

function getToutiaoCoverMode({ hasTagSelector }) {
  return hasTagSelector ? "horizontal" : "vertical";
}

function getToutiaoCoverItemSelector() {
  return "body .Dialog-container .m-server-bg-list .m-system-i";
}

function getToutiaoCoverTriggerSelector() {
  // 新版页面横屏挂在 .video-form-item-control，竖屏挂在 .xigua-poster-editor.portrait；
  // 保留老版 .video-form-basic .form-item-poster 兜底。
  return [
    ".video-form-item-control .fake-upload-trigger",
    ".xigua-poster-editor.portrait .fake-upload-trigger",
    ".video-form-basic .form-item-poster .fake-upload-trigger",
    ".xigua-poster-editor .fake-upload-trigger",
  ].join(", ");
}

function getToutiaoPosterDialogSelector() {
  return "body .Dialog-container .m-poster-upgrade";
}

function shouldClickToutiaoCoverClip({ hasTagSelector }) {
  return Boolean(hasTagSelector);
}

function isToutiaoProgressComplete(progress = {}) {
  const values = [
    progress.style,
    progress.width,
    progress.ariaValueNow,
    progress.textContent,
  ]
    .filter(value => value !== undefined && value !== null)
    .map(value => String(value).replace(/\s+/g, "").toLowerCase());

  return values.some(value =>
    value === "100" ||
    value === "100%" ||
    value.includes("width:100%") ||
    value.includes("width:100.0%")
  );
}

function shouldRetryToutiaoProgressMissing({ missingCount, maxMissingCount = 10 }) {
  return Number(missingCount) >= maxMissingCount;
}

module.exports = {
  getToutiaoCoverItemSelector,
  getToutiaoCoverMode,
  getToutiaoCoverTriggerSelector,
  getToutiaoPosterDialogSelector,
  isToutiaoProgressComplete,
  shouldRetryToutiaoProgressMissing,
  shouldClickToutiaoCoverClip,
  clickToutiaoDraftButton,
};

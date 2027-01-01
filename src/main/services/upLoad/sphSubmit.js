// 直接发表专用。与草稿、定时分开，所有点击都发生在同一次页面调用中。
// 只有明确返回 waiting 才能再次查找按钮。通道断开时点击可能已经送达。
export async function clickSphPublishButton(page, notices, timeout) {
  const deadline = Date.now() + timeout;
  do {
    let result;
    try {
      result = await page.evaluate(submitSphInPage, notices);
    } catch (_) {
      console.warn("[sph] 发表调用未返回，停止点击并核对平台结果");
      return;
    }
    if (result !== "waiting") {
      console.log("[sph] 发表操作", result || "unknown");
      return;
    }
    await page.waitForTimeout(400);
  } while (Date.now() < deadline);
  throw new Error("未找到可用的视频号发表按钮");
}

// Puppeteer 单独序列化本函数，复用上传阶段建立的提醒识别规则。
export function submitSphInPage(watcher) {
  if (watcher.started) return "already-started";
  const { dialogs, actions, visible, enabled, isNotice, textOf } = watcher;
  const shadow = () => document.querySelector("wujie-app.wujie_iframe")?.shadowRoot;
  const root = shadow();
  if (!root || watcher.check()) return "waiting";
  const layers = (selector) => [root, document].flatMap(
    (parent) => Array.from(parent.querySelectorAll(selector)).filter(visible)
  );
  const selector = ".form-btns>div:last-child button";
  const publish = root.querySelector(selector);
  const ready = () => publish && enabled(publish) && visible(publish) &&
    /^(发表|发布)$/.test(textOf(publish)) && publish.getAttribute("aria-busy") !== "true" &&
    !publish.matches(".loading, .is-loading, .weui-desktop-btn_loading") &&
    !root.querySelector('.post-time-wrap input[value="1"]:checked') &&
    root.querySelectorAll(selector).length === 1 && root.querySelector(selector) === publish;
  if (!publish || !enabled(publish)) return "waiting";
  publish.scrollIntoView({ block: "center", inline: "center" });
  if (!ready() || layers(dialogs).length) return "waiting";

  const href = location.href;
  const signals = '[role="alert"], [role="status"], [class*="toast" i], .ant-message, .weui-desktop-tips';
  const receipt = /(?:发表|发布|提交|上传)(?:中|成功|失败)|已(?:提交|发表|发布)|审核中|等待审核|提交审核|稍后再试/;
  const busy = () => layers(signals).length > 0 || receipt.test(textOf(root.host)) ||
    Array.from(root.querySelectorAll(".form-btns")).some((el) => receipt.test(textOf(el)));
  // 首击前停止后台的关窗轮询，不能把转码时的旧提醒当成首击被挡住的证据。
  watcher.stop();
  watcher.started = true;
  return new Promise((resolve) => {
    let notice = null;
    let closedAt = 0;
    let timer;
    const start = Date.now();
    const finish = (state) => {
      clearInterval(timer);
      observer.disconnect();
      root.removeEventListener("click", onClick, true);
      root.removeEventListener("input", onEdit, true);
      window.removeEventListener("pagehide", onEdit);
      resolve(state);
    };
    let ownClick = false;
    const onEdit = () => finish("form-changed");
    const onClick = (event) => {
      if (!ownClick && !notice?.contains(event.target)) finish("other-click");
    };
    // 即使「提交中」只闪过一帧，也不能在提示消失后又发一次。
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.target === publish && ["disabled", "aria-disabled", "aria-busy"].includes(change.attributeName)) {
          return finish("button-changed");
        }
        if (change.type === "characterData" && receipt.test(change.oldValue || "")) return finish("receipt");
        for (const node of [...change.addedNodes, ...change.removedNodes]) {
          if (receipt.test(node.textContent || "")) return finish("receipt");
        }
      }
      if (busy() || !ready() || root !== shadow()) finish("changed");
    });
    const watch = { subtree: true, childList: true, characterData: true, characterDataOldValue: true,
      attributes: true, attributeFilter: ["disabled", "aria-disabled", "aria-busy", "class", "hidden", "style"] };
    observer.observe(root, watch);
    observer.observe(document.body, watch);
    root.addEventListener("click", onClick, true);
    root.addEventListener("input", onEdit, true);
    window.addEventListener("pagehide", onEdit);

    const tick = () => {
      try {
        if (Date.now() - start > 5000 || location.href !== href || shadow() !== root ||
            !ready() || busy()) return finish("no-retry");
        const open = layers(dialogs);
        if (!notice) {
          if (!open.length) return;
          if (open.length !== 1 || !isNotice(open[0])) return finish("other-dialog");
          const buttons = Array.from(open[0].querySelectorAll(actions)).filter(visible);
          if (buttons.length !== 1 || textOf(buttons[0]) !== "我知道了" ||
              open[0].querySelector("input,select,textarea")) return finish("requires-user");
          if (!enabled(buttons[0])) return;
          notice = open[0];
          buttons[0].click();
          return;
        }
        if (open.length) {
          if (closedAt || open.length !== 1 || open[0] !== notice || !isNotice(notice)) {
            finish("dialog-changed");
          }
          return;
        }
        // 连续一段时间无弹窗、无回执，且仍是原页同一可用按钮，才允许一次补点。
        if (!closedAt) closedAt = Date.now();
        if (Date.now() - closedAt < 650) return;
        ownClick = true;
        publish.click();
        finish("retried-once");
      } catch (_) {
        finish("uncertain");
      }
    };
    timer = setInterval(tick, 100);
    ownClick = true;
    try {
      publish.click();
    } catch (_) {
      finish("uncertain");
    } finally {
      ownClick = false;
    }
  });
}

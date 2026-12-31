// 在创作者中心页面独立执行，不能引用模块变量。只返回判断结果，不传回页面内容。
export function isDouyinLoginErrorPage() {
  const url = new URL(location.href);
  if (url.origin !== "https://creator.douyin.com" ||
      !/^\/(?:creator-micro\/home\/?|login\/?)?$/.test(url.pathname) ||
      document.readyState === "loading" || !document.body) return false;
  const text = (document.body.innerText || "").replace(/\s+/g, "");
  if (!text.includes("页面暂时无法打开") ||
      !/为保护账号安全[，,]?请刷新重试|如果仍无法打开[，,]?请重新登录/.test(text) ||
      !text.includes("重新登录刷新重试")) return false;
  if (/扫码登录|验证码|短信登录|滑块|完成.{0,6}验证|作品管理|数据中心/.test(text)) return false;
  const components = document.querySelectorAll(
    '#animate_qrcode_container, [class*="qrcode" i], [id*="captcha" i], [class*="captcha" i], ' +
    'iframe[src*="verify"], iframe[src*="captcha"], input[type="tel"]'
  );
  return !Array.from(components).some(el => el.getClientRects().length > 0);
}

export async function hasDouyinLoginError(win) {
  try {
    if (win.isDestroyed() || new URL(win.webContents.getURL()).origin !== "https://creator.douyin.com") return false;
    return await win.webContents.executeJavaScript("(" + isDouyinLoginErrorPage.toString() + ")()") === true;
  } catch (_) {
    return false; // 导航期间旧文档可能已经销毁。
  }
}

// 只观察用户打开的抖音窗口。每次导航后短时复查，同一窗口最多提示一次。
export function watchDouyinLoginPage(win, onErrorPage) {
  const contents = win.webContents;
  let timer;
  let revision = 0;
  const cancel = () => {
    revision++;
    clearTimeout(timer);
  };
  const stop = () => {
    cancel();
    contents.removeListener("dom-ready", start);
    contents.removeListener("did-finish-load", start);
    contents.removeListener("did-start-navigation", navigating);
    contents.removeListener("did-navigate-in-page", navigate);
    win.removeListener("closed", stop);
  };
  const start = () => {
    cancel();
    const current = revision;
    let previous = false;
    let remaining = 12;
    const check = async () => {
      const failed = await hasDouyinLoginError(win);
      if (current !== revision || win.isDestroyed()) return;
      if (failed && previous) {
        stop();
        try {
          await onErrorPage();
        } catch (_) {
          console.warn("[douyin-login] 无法显示登录环境重置提示");
        }
        return;
      }
      previous = failed;
      if (--remaining) timer = setTimeout(check, 1000);
    };
    timer = setTimeout(check, 1000);
  };
  const navigating = (_event, _url, _inPage, mainFrame) => { if (mainFrame) cancel(); };
  const navigate = (_event, _url, mainFrame) => { if (mainFrame) start(); };
  contents.on("dom-ready", start);
  contents.on("did-finish-load", start);
  contents.on("did-start-navigation", navigating);
  contents.on("did-navigate-in-page", navigate);
  win.once("closed", stop);
}

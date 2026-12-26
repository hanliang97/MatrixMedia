import ptConfig from "../config/ptConfig";

const accountLoginWindows = new Map();

// 掘金的登录页、首页和创作者后台共用账号窗口，文章预览和编辑器仍可独立打开。
export function isJuejinAccountPage(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.origin === "https://juejin.cn" &&
      (url.pathname === "/" || /^\/(login|creator)(\/|$)/.test(url.pathname));
  } catch (_) {
    return false;
  }
}

// 复用登录页或作品列表时切回首页。编辑器等其他页面只聚焦，避免丢失输入。
export function shouldSwitchAccountEntry(pt, currentUrl, targetUrl) {
  const config = ptConfig[pt];
  if (!config || !currentUrl || ![config.dashboard, config.index].includes(targetUrl)) return false;
  const path = url => url.split(/[?#]/)[0].replace(/\/$/, "");
  const current = path(currentUrl);
  if (current === path(targetUrl)) return false;
  if (pt === "掘金" && isJuejinAccountPage(currentUrl)) return true;
  return [config.index, config.listIndex, config.dashboard].some(url => url && current === path(url));
}

function isWindowAlive(win) {
  return win && (!win.isDestroyed || !win.isDestroyed());
}

export function registerAccountLoginWindow(win, partition) {
  if (!win || !partition) return;
  accountLoginWindows.set(partition, win);
  win._mmAccountLoginPartition = partition;
  if (typeof win.on === "function") {
    win.on("closed", () => {
      if (accountLoginWindows.get(partition) === win) {
        accountLoginWindows.delete(partition);
      }
    });
  }
}

export function getAccountLoginWindowByPartition(partition) {
  const win = accountLoginWindows.get(partition);
  if (isWindowAlive(win)) return win;
  accountLoginWindows.delete(partition);
  return null;
}

export function closeOtherAccountLoginWindows(partition) {
  for (const [currentPartition, win] of accountLoginWindows.entries()) {
    if (!isWindowAlive(win)) {
      accountLoginWindows.delete(currentPartition);
      continue;
    }
    if (currentPartition === partition) continue;
    try {
      win.close();
    } catch (_) {
      /* ignore */
    }
  }
}

export function destroyAccountLoginWindows() {
  for (const [partition, win] of accountLoginWindows.entries()) {
    if (!isWindowAlive(win)) {
      accountLoginWindows.delete(partition);
      continue;
    }
    try {
      win.destroy();
    } catch (_) {
      /* ignore */
    }
  }
  accountLoginWindows.clear();
}

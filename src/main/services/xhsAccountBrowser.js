import { app } from "electron";
import path from "path";
import { createHash } from "crypto";
import puppeteer from "puppeteer-core";
import { resolveChromePath } from "./chromeConfig.js";
import { evaluateLoginCookies } from "../../shared/loginState.js";
import { readCreatorLogin } from "./creatorLoginProbe.js";
import ptConfig from "../config/ptConfig";
import { DEVTOOLS_PROTOCOL_TIMEOUT_MS } from "./devToolsEndpoint.js";

// 内置窗口与 Chrome 不能互相证明已登录。旧的共用目录无法确定归属，保留原目录，不分配给任一账号。
const browsers = new Map();
const probes = new Map();
const loginPages = new Map();
const watching = new WeakMap();

export function xhsProfileDir(partition) {
  if (!partition) throw new Error("缺少小红书账号");
  return path.join(app.getPath("userData"), "chrome-xhs-profiles",
    createHash("sha256").update(partition).digest("hex"));
}

async function launch(partition, headless) {
  const executablePath = resolveChromePath();
  if (!executablePath) throw new Error("请先在发布设置中配置 Chrome 路径");
  return puppeteer.launch({
    executablePath, headless,
    userDataDir: xhsProfileDir(partition),
    defaultViewport: headless ? { width: 1280, height: 900 } : null,
    protocolTimeout: DEVTOOLS_PROTOCOL_TIMEOUT_MS,
    timeout: 12000,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
}

// 复用该账号已打开的浏览器，发布使用独立标签页，避免覆盖用户正在看的后台。
export async function xhsBrowser(partition) {
  if (probes.has(partition)) await probes.get(partition).catch(() => {});
  if (!browsers.has(partition)) {
    const pending = launch(partition, false);
    browsers.set(partition, pending);
    const forget = () => {
      if (browsers.get(partition) === pending) {
        browsers.delete(partition);
        loginPages.delete(partition);
      }
    };
    pending.then(browser => browser.once("disconnected", forget), forget);
  }
  return browsers.get(partition);
}

// 登录页完成跳转或扫码后主动确认，用户无需先关掉 Chrome。关闭时再做一次兜底。
function watchChromeLogin(page, verify) {
  if (watching.has(page)) return;
  let stopped = false;
  let timer;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    watching.delete(page);
    page.off("close", closed);
  };
  const closed = () => { stop(); setTimeout(verify, 1200); };
  watching.set(page, stop);
  page.once("close", closed);
  const deadline = Date.now() + 5 * 60000;
  const check = async () => {
    const ready = await page.evaluate(readCreatorLogin, "小红书", ptConfig.小红书.dashboard).catch(() => null);
    if (stopped) return;
    if (ready === true) {
      stop();
      await verify();
    } else if (Date.now() < deadline) timer = setTimeout(check, 1500);
    else stop();
  };
  timer = setTimeout(check, 1500);
}

// 仅操作矩媒用 xhsProfileDir 启动的账号专用实例。先检查占用情况，再撤销登录验证和清理。
export async function prepareXhsChromeReset(partition) {
  const browser = await xhsBrowser(partition);
  const login = loginPages.get(partition);
  const pages = await browser.pages();
  const canClose = page => {
    if (page.url() === "about:blank") return true;
    if (page !== login) return false;
    const url = new URL(page.url());
    return url.origin === new URL(ptConfig.小红书.index).origin &&
      /^\/(?:new\/home|login|signin)?\/?$/.test(url.pathname);
  };
  if (pages.some(page => !canClose(page))) return null;
  return async () => {
    // 用新标签页清理，避免旧页面重写数据，重新登录也不会继承原标签页的 sessionStorage。
    const blank = pages.find(page => page !== login && !page.isClosed() && page.url() === "about:blank") ||
      await browser.newPage();
    if ((await browser.pages()).some(page => !canClose(page))) throw new Error("浏览器页面已变更");
    if (login && !login.isClosed()) {
      if (!canClose(login)) throw new Error("登录页已变更");
      watching.get(login)?.();
      await login.close();
    }
    loginPages.set(partition, blank);
    const client = await blank.target().createCDPSession();
    try {
      await client.send("Network.clearBrowserCookies");
      await client.send("Network.clearBrowserCache");
      for (const origin of [new URL(ptConfig.小红书.index).origin, "https://www.xiaohongshu.com", "https://xiaohongshu.com"]) {
        await client.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
      }
    } finally {
      await client.detach().catch(() => {});
    }
  };
}

export async function openXhsAccount(partition, url, verify) {
  const browser = await xhsBrowser(partition);
  let page = loginPages.get(partition);
  const reused = Boolean(page && !page.isClosed());
  if (!reused) {
    page = (await browser.pages()).find(p => p.url() === "about:blank") || await browser.newPage();
    loginPages.set(partition, page);
  }
  if (verify) watchChromeLogin(page, verify);
  await page.bringToFront();
  if (!reused || page.url() !== url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  return { ok: true, reused };
}

async function checkChrome(partition) {
  const existing = browsers.get(partition);
  const browser = await (existing || launch(partition, true));
  let page;
  try {
    page = await browser.newPage();
    const url = ptConfig.小红书.dashboard;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 12000 });
    let previous = null;
    for (let i = 0; i < 18; i++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const result = await page.evaluate(readCreatorLogin, "小红书", url).catch(() => null);
      if (typeof result === "boolean" && previous === result) {
        if (!result) return { loggedIn: false };
        const credentials = await page.cookies(url);
        const { expireMs } = evaluateLoginCookies("小红书", credentials.map(cookie => ({
          name: cookie.name, value: cookie.value,
          expirationDate: cookie.expires > 0 ? cookie.expires : undefined,
        })));
        return { loggedIn: true, expireMs };
      }
      previous = result;
    }
    return null;
  } finally {
    if (!existing) await browser.close();
    else if (page) await page.close().catch(() => {});
  }
}

export function probeXhsChrome(partition) {
  if (!probes.has(partition)) {
    probes.set(partition, checkChrome(partition).finally(() => probes.delete(partition)));
  }
  return probes.get(partition);
}

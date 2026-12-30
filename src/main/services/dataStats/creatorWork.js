import { BrowserWindow } from "electron";
import { buildAccountPartition } from "../../../shared/accountPartition.js";
import { statsWorkLink } from "../../../shared/ledgerLink.cjs";
import { findWorkById } from "../../../shared/workStatsMatch.js";
import ptConfig from "../../config/ptConfig.js";
import { activeStatsAccounts } from "../accountLookup.js";
import { applyAccountProxyForTask } from "../proxyConfig.js";
import store from "./store.js";

// 视频号助手的作品卡片在微前端的影子树中。遇到同名作品时不能用标题或列表顺序猜测。
const playChannelsWork = String.raw`async (url, workId) => {
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const matches = card => {
    const attrs = ["data-object-id", "data-export-id", "data-feed-id", "data-id"];
    const fields = card.querySelectorAll("[data-object-id],[data-export-id],[data-feed-id],[data-id]");
    return [card, ...fields].some(el => attrs.some(name => el.getAttribute(name) === workId));
  };
  for (let i = 0; i < 40; i++) {
    if (location.origin + location.pathname !== url) return false;
    const roots = Array.from(document.querySelectorAll("wujie-app"), el => el.shadowRoot).filter(Boolean);
    const cards = [document, ...roots].flatMap(root => Array.from(root.querySelectorAll(".post-feed-item"))).filter(visible);
    const hits = cards.filter(matches);
    if (hits.length > 1) return false;
    const cover = hits[0]?.querySelector(".post-cover,.feed-cover,.post-feed-cover");
    if (visible(cover)) {
      cover.scrollIntoView({ block: "center" });
      cover.click();
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}`;

// 助手可能先加载列表再跳至扫码页。导航会销毁正在执行的脚本，不能一直等待其返回。
async function playInChannels(contents, url, workId) {
  if (contents.getURL().split(/[?#]/)[0] !== url) return false;
  let timer, stop;
  const left = new Promise(resolve => {
    stop = () => resolve(false);
    timer = setTimeout(stop, 12000);
    contents.once("did-navigate", stop);
    contents.once("destroyed", stop);
  });
  try {
    const script = "(" + playChannelsWork + ")(" + JSON.stringify(url) + "," + JSON.stringify(workId) + ")";
    return await Promise.race([contents.executeJavaScript(script, true), left]);
  } finally {
    clearTimeout(timer);
    contents.removeListener("did-navigate", stop);
    contents.removeListener("destroyed", stop);
  }
}

// 只允许从当前启用账号的台账进入。窗口地址、分区均由主进程确定。
export async function openCreatorWork({ accountId, workId } = {}) {
  const account = activeStatsAccounts(store).find(a => a.accountId === accountId);
  if (!account || store.ledgerConflictIds().has(accountId)) throw Error("无法确认作品所属账号");
  const { platform } = account;
  const work = findWorkById(store.readLedgerSnapshot(accountId).works, workId);
  const { url, urlKind } = work ? statsWorkLink(platform, work) : {};
  if (urlKind !== "creator") throw Error("无法确认后台作品");
  const partition = buildAccountPartition(account.accountKey, platform);
  await applyAccountProxyForTask({ partition, pt: platform });
  const win = new BrowserWindow({
    width: 1200, height: 820, autoHideMenuBar: true, title: platform + " · 原作品",
    webPreferences: { partition, sandbox: true, nodeIntegration: false, contextIsolation: true },
  });
  const contents = win.webContents;
  contents.setUserAgent(ptConfig[platform].useragent);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const origin = new URL(url).origin;
  const guard = (event, target) => {
    if (!target.startsWith(origin + "/")) event.preventDefault();
  };
  contents.on("will-navigate", guard);
  contents.on("will-redirect", guard);
  try {
    await win.loadURL(url);
    if (platform === "视频号") return await playInChannels(contents, url, workId);
    // 单条详情渲染后核对页面显示的 ID，再点击该条作品的封面。登录页不自动操作。
    return await contents.executeJavaScript(`(async () => {
      for (let n = 0; n < 32; n++) {
        if (location.href !== ${JSON.stringify(url)}) return false;
        const info = document.querySelector(".video-basic-info");
        const id = info?.querySelector(".video-basic-info-meta-id")?.innerText.match(/\\d+/)?.[0];
        const cover = info?.querySelector(".video-basic-info-cover-player");
        if (id === ${JSON.stringify(workId)} && cover?.getClientRects().length) {
          cover.click();
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      return false;
    })()`, true);
  } catch (_) {
    if (win.isDestroyed()) return;
    if (platform === "视频号" && contents.getURL().startsWith(origin + "/login")) return false;
    win.destroy();
    throw Error(platform + "作品页加载失败");
  }
}

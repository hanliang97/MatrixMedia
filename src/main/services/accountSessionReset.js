import { app, BrowserWindow, dialog, session } from "electron";
import path from "path";
import { accountDisplayLabel, buildAccountPartitionOf, recordAccountKeyOf, recordGroupOf } from "../../shared/accountIdentity.js";
import { normalizePlatform } from "../../shared/accountIdentityCore.cjs";
import { loginCheckKey } from "../../shared/loginCheck.js";
import ptConfig from "../config/ptConfig";
import { getAccountInventory } from "./accountLookup.js";
import { getLoginCheck, resetLoginState } from "./accountLoginCheck.js";
import { getAccountLoginWindowByPartition } from "./accountLoginWindowManager.js";
import { hasDouyinLoginError } from "./douyinLoginPage.js";
import { listActivePublishWindows } from "./publishWindowRegistry.js";
import { prepareXhsChromeReset } from "./xhsAccountBrowser.js";
import { resetSphCookieSession } from "./sphCookieSession.js";
import { clearSphLoginBackup, hasSphLoginBackup, saveSphLoginBackup } from "./cliLogin/sphLoginBackup.js";

const requests = new Set();
const fail = message => ({ ok: false, message });
const cancelled = { ok: true, cancelled: true };

// 清理操作不能按 phone 前缀模糊匹配，也不能信任渲染进程传入的分区或跳转地址。
function resolveTarget({ pt, partition, phone, id, useRealBrowser = false }) {
  if (typeof pt !== "string" || !Object.prototype.hasOwnProperty.call(ptConfig, pt) ||
      !ptConfig[pt].index || !partition || !phone || typeof useRealBrowser !== "boolean") return null;
  const { rows, complete } = getAccountInventory();
  if (!complete) return null;
  const shared = rows.filter(row => normalizePlatform(row.pt) === pt && recordAccountKeyOf(row) &&
    buildAccountPartitionOf(row, pt) === partition &&
    (pt === "小红书" && Boolean(row.useRealBrowser)) === useRealBrowser);
  const account = shared.find(row => row.phone === phone && (id == null || row.id === id));
  if (!account) return null;
  const groups = [...new Set(shared.map(recordGroupOf))].sort().join("、");
  return { account, groups, label: accountDisplayLabel(account, pt) };
}

const backupDir = () => path.join(app.getPath("userData"), "sph-login-backup");

function busyReason(identity, isPublishing, isSphChromeActive) {
  const { pt, partition } = identity;
  if (isPublishing(partition) || listActivePublishWindows({ userDataDir: app.getPath("userData") })
    .some(item => item.partition === partition)) return "该账号有排队中或正在执行的发布任务，请在任务结束后重试。";
  if (getLoginCheck(loginCheckKey(identity))?.status === "checking") return "该账号正在验证登录，请稍后重试。";
  if (pt === "视频号") {
    if (isSphChromeActive(partition)) return "该视频号正在使用 Chrome 登录，请结束登录后重试。";
    if (hasSphLoginBackup(backupDir(), partition)) return "该视频号有待恢复的登录备份。请先完成命令行登录，或用账号查询恢复中断的登录后再重试。";
  }
  return "";
}

async function clearEmbeddedSession(ses, { pt, partition }) {
  const clearStorage = async () => {
    const storages = ["localstorage", "indexdb", "serviceworkers", "cachestorage"];
    if (pt !== "视频号") storages.push("cookies");
    await ses.clearStorageData({ storages });
    await ses.clearCache();
  };
  if (pt === "视频号") {
    const dir = backupDir();
    await resetSphCookieSession(ses, snapshot => {
      saveSphLoginBackup(dir, partition, snapshot, { reset: true });
      return () => {
        clearSphLoginBackup(dir, partition);
        if (hasSphLoginBackup(dir, partition)) throw new Error("视频号重置快照清理失败");
      };
    }, clearStorage);
  } else {
    await clearStorage();
    await ses.cookies.flushStore();
  }
}

function confirmOptions(target, { pt, useRealBrowser }, automatic) {
  const mode = useRealBrowser ? "该账号专用的 Chrome" : "该账号的内置浏览器";
  const scope = pt === "小红书" ? "另一种浏览器模式的登录状态不受影响。"
    : pt === "视频号" ? "不会清理「使用 Chrome 登录」的独立目录。" : "";
  return {
    type: "warning", title: "重置登录环境",
    message: automatic ? "抖音登录页面暂时无法打开，是否重置登录环境？" : "重置当前" + pt + "账号的登录环境？",
    detail: target.label + "（分组 " + target.groups + "）\n\n" +
      "将关闭登录页，清除" + mode + "中的登录凭证、网站数据和缓存。请先保存网页中未提交的内容。" + scope +
      "\n重新登录后，以上分组会共用新的登录状态。账号配置、发布记录、定时任务和统计数据会保留。",
    buttons: ["取消", "重置并重新登录"], defaultId: 0, cancelId: 0, noLink: true,
  };
}

// 手动入口和异常页提示共用同一次主进程确认。确认期间若账号、窗口或页面已改变则不清理。
export async function requestAccountReset(args, { parent, automatic, isPublishing, isSphChromeActive, stopWatching, reopen }) {
  const { partition, pt, phone, useRealBrowser = false } = args;
  const identity = { partition, pt, phone, useRealBrowser };
  if (automatic && pt !== "抖音") return cancelled;
  if (requests.has(partition)) return fail("正在处理此账号的登录重置，请勿重复操作。");
  requests.add(partition);
  try {
    const target = resolveTarget(args);
    if (!target) return fail("无法核对账号或浏览器模式，请刷新账号列表后重试。");
    const currentWindow = () => useRealBrowser ? null : getAccountLoginWindowByPartition(partition);
    const oldWin = currentWindow();
    if (!parent || parent.isDestroyed() || (automatic && oldWin !== parent)) return cancelled;
    const busy = busyReason(identity, isPublishing, isSphChromeActive);
    if (busy) return fail(busy);
    const { response } = await dialog.showMessageBox(parent, confirmOptions(target, identity, automatic));
    if (response !== 1 || parent.isDestroyed()) return cancelled;
    if (automatic && !await hasDouyinLoginError(parent)) return cancelled;
    const recheck = () => {
      const latest = resolveTarget(args);
      if (!latest || parent.isDestroyed() || latest.groups !== target.groups || latest.label !== target.label ||
          latest.account.id !== target.account.id || currentWindow() !== oldWin) {
        return "账号或登录窗口已变更，请重新确认。";
      }
      return busyReason(identity, isPublishing, isSphChromeActive);
    };
    const blocked = recheck();
    if (blocked) return fail(blocked);
    let clear;
    const config = ptConfig[pt];
    if (useRealBrowser) {
      try { clear = await prepareXhsChromeReset(partition); }
      catch (_) { return fail("无法打开该账号专用的 Chrome，请检查浏览器设置后重试。"); }
      if (!clear) return fail("专用 Chrome 中有其他页面，请先保存内容并关闭这些页面后重试。");
      // 启动专用 Chrome 可能需要数秒，期间账号设置和发布队列都可能变更。
      const changed = recheck();
      if (changed) return fail(changed);
    } else {
      const ses = session.fromPartition(partition);
      if (BrowserWindow.getAllWindows().some(win => win !== oldWin && win.webContents.session === ses)) {
        return fail("该账号还有其他窗口在使用，请关闭后重试。");
      }
      if (oldWin) {
        const pathOf = url => url.split(/[?#]/)[0].replace(/\/$/, "");
        const current = pathOf(oldWin.webContents.getURL());
        if (!automatic && ![config.index, config.dashboard].some(url => url && pathOf(url) === current)) {
          return fail("请先保存未完成的内容并关闭该账号的后台窗口，再重试。");
        }
        stopWatching(oldWin);
        oldWin.destroy();
      }
      clear = () => clearEmbeddedSession(ses, identity);
    }
    try {
      await resetLoginState(identity, clear);
    } catch (_) {
      return fail("登录环境重置未完成，请退出矩媒后重新打开，验证该账号并重试。");
    }
    try {
      const result = await reopen({
        ...identity, recheck: true, title: target.label,
        url: config.index, useragent: config.useragent,
      });
      if (result?.ok) return { ok: true };
    } catch (_) { /* 已经清理成功，不能提示用户再清理一次。 */ }
    return fail("登录环境已重置，但登录窗口未能打开。请检查代理或网络后点击「打开账号后台」。");
  } catch (_) {
    return fail("无法重置登录环境，请检查账号和窗口状态后重试。");
  } finally {
    requests.delete(partition);
  }
}

export function isLoginResetRequested(partition) {
  return requests.has(partition);
}

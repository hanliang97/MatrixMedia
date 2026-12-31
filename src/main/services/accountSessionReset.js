import { app, BrowserWindow, dialog, session } from "electron";
import { accountDisplayLabel, buildAccountPartitionOf, recordAccountKeyOf, recordGroupOf } from "../../shared/accountIdentity.js";
import { normalizePlatform } from "../../shared/accountIdentityCore.cjs";
import ptConfig from "../config/ptConfig";
import { getAccountInventory } from "./accountLookup.js";
import { getLoginCheck, resetLoginState } from "./accountLoginCheck.js";
import { getAccountLoginWindowByPartition } from "./accountLoginWindowManager.js";
import { hasDouyinLoginError } from "./douyinLoginPage.js";
import { listActivePublishWindows } from "./publishWindowRegistry.js";

const requests = new Set();
const fail = message => ({ ok: false, message });
const cancelled = { ok: true, cancelled: true };

// 清理操作不能按 phone 前缀模糊匹配，也不能信任渲染进程传入的分区或跳转地址。
function resolveTarget({ pt, partition, phone, id }) {
  if (pt !== "抖音" || !partition || !phone) return null;
  const { rows, complete } = getAccountInventory();
  if (!complete) return null;
  const shared = rows.filter(row => normalizePlatform(row.pt) === pt && recordAccountKeyOf(row) &&
    buildAccountPartitionOf(row, pt) === partition);
  const account = shared.find(row => row.phone === phone && (id == null || row.id === id));
  if (!account) return null;
  const groups = [...new Set(shared.map(recordGroupOf))].sort().join("、");
  return { account, groups, label: accountDisplayLabel(account, pt) };
}

function busyReason(partition, isPublishing) {
  if (isPublishing(partition) || listActivePublishWindows({ userDataDir: app.getPath("userData") })
    .some(item => item.partition === partition)) return "该账号有排队中或正在执行的发布任务，请在任务结束后重试。";
  if (getLoginCheck(partition)?.status === "checking") return "该账号正在验证登录，请稍后重试。";
  return "";
}

// 手动入口和异常页提示共用同一次主进程确认。确认期间若账号、窗口或页面已改变则不清理。
export async function requestDouyinReset(args, { parent, automatic, isPublishing, stopWatching, reopen }) {
  const { partition, pt, phone } = args;
  if (requests.has(partition)) return fail("正在处理此账号的登录重置，请勿重复操作。");
  requests.add(partition);
  try {
    const target = resolveTarget(args);
    const oldWin = getAccountLoginWindowByPartition(partition);
    if (!target) return fail("无法核对抖音账号，请刷新账号列表后重试。");
    if (!parent || parent.isDestroyed() || (automatic && oldWin !== parent)) return cancelled;
    const busy = busyReason(partition, isPublishing);
    if (busy) return fail(busy);
    const { response } = await dialog.showMessageBox(parent, {
      type: "warning",
      title: "重置登录环境",
      message: automatic ? "抖音登录页面暂时无法打开，是否重置登录环境？" : "重置当前抖音账号的登录环境？",
      detail: target.label + "（分组 " + target.groups + "）\n\n" +
        "将关闭该账号的登录窗口，清除登录凭证、网站数据和缓存。共用此登录环境的分组都需要重新扫码。\n" +
        "账号配置、发布记录、定时任务和统计数据会保留。",
      buttons: ["取消", "重置并重新登录"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1 || parent.isDestroyed()) return cancelled;
    if (automatic && !await hasDouyinLoginError(parent)) return cancelled;
    const latest = resolveTarget(args);
    if (!latest || latest.groups !== target.groups || latest.label !== target.label ||
        latest.account.id !== target.account.id || getAccountLoginWindowByPartition(partition) !== oldWin) {
      return fail("账号或登录窗口已变更，请重新确认。");
    }
    const blocked = busyReason(partition, isPublishing);
    if (blocked) return fail(blocked);
    const ses = session.fromPartition(partition);
    if (BrowserWindow.getAllWindows().some(win => win !== oldWin && win.webContents.session === ses)) {
      return fail("该账号还有其他窗口在使用，请关闭后重试。");
    }
    if (oldWin) {
      const current = oldWin.webContents.getURL().split(/[?#]/)[0].replace(/\/$/, "");
      if (!automatic && current !== ptConfig.抖音.index) {
        return fail("请先保存未完成的内容并关闭该账号的后台窗口，再重试。");
      }
      stopWatching(oldWin);
      oldWin.destroy();
    }
    try {
      await resetLoginState({ pt, partition }, async () => {
        await ses.clearStorageData({ storages: ["cookies", "localstorage", "indexdb", "serviceworkers", "cachestorage"] });
        await ses.clearCache();
        await ses.cookies.flushStore();
      });
    } catch (_) {
      return fail("登录环境重置未完成，请退出矩媒后重新打开，验证该账号并重试。");
    }
    try {
      const result = await reopen({
        pt, partition, phone, recheck: true, title: latest.label,
        url: ptConfig.抖音.index, useragent: ptConfig.抖音.useragent,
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

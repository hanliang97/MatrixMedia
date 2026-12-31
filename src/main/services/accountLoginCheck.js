import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { app, session } from "electron";
import ptConfig from "../config/ptConfig";
import { evaluateLoginCookies } from "../../shared/loginState.js";
import { currentLoginCheck, loginCheckKey, loginCheckRecord } from "../../shared/loginCheck.js";
import { applyAccountProxyForTask } from "./proxyConfig.js";
import { probeSphSession } from "./sphAuthProbe.js";
import { probeCreatorLogin } from "./creatorLoginProbe.js";
import { probeXhsChrome } from "./xhsAccountBrowser.js";

const pending = new Map();
const resetting = new Set();
const subscribers = new Set();
const unsaved = new Set();

export function subscribeLoginChecks(sender) {
  if (subscribers.has(sender)) return;
  subscribers.add(sender);
  sender.once("destroyed", () => subscribers.delete(sender));
}

function notify(key, record) {
  for (const sender of subscribers) {
    try { sender.send("account:login-changed", key, record); }
    catch (_) { subscribers.delete(sender); }
  }
}

// 各账号分别原子写入，定时任务和界面读取相同的时间与结论。只保存状态和时间。
function recordPath(key) {
  const id = createHash("sha256").update(key).digest("hex");
  return path.join(app.getPath("userData"), "login-checks", id + ".json");
}

export function getLoginCheck(key) {
  if (pending.has(key)) return { status: "checking" };
  if (unsaved.has(key)) return { status: "error" };
  try {
    return currentLoginCheck(JSON.parse(fs.readFileSync(recordPath(key), "utf8")));
  } catch (_) {
    return null;
  }
}

// 账号列表也会在启动和巡检时读取。只读当前浏览器的验证结论，不能借用另一种
// 浏览器的登录态，或用局部 Cookie 覆盖后台验证结果、延长有效期。
export function getXhsLoginVerdict(account) {
  const record = getLoginCheck(loginCheckKey(account));
  if (record?.status === "valid") {
    return { loggedIn: true, reason: "", expireMs: record.expiresAt };
  }
  if (record?.status === "invalid") {
    return { loggedIn: false, reason: "登录已失效，请重新登录", expireMs: null };
  }
  const reasons = {
    expired: "登录验证已过期，请重新验证",
    checking: "正在验证登录",
    error: "无法确认登录状态，请重新验证",
  };
  return {
    loggedIn: false, verificationPending: true, expireMs: null,
    reason: reasons[record?.status] || "尚未验证，请在账号管理中验证登录",
  };
}

function save(key, record) {
  try {
    const file = recordPath(key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(temp, file);
    unsaved.delete(key);
  } catch (_) {
    unsaved.add(key);
    record = { status: "error" };
  }
  notify(key, record);
  return record;
}

export function invalidateLogin(account) {
  const key = loginCheckKey(account);
  pending.delete(key);
  return save(key, loginCheckRecord("invalid"));
}

// 清理前先撤销旧的发布许可。清理过程中不能启动新探测，避免旧页面重新写回登录态。
export async function resetLoginState(account, clearSession) {
  const key = loginCheckKey(account);
  if (resetting.has(key) || pending.has(key)) throw new Error("该账号正在验证或重置，请稍后重试");
  resetting.add(key);
  try {
    if (invalidateLogin(account).status !== "invalid") throw new Error("无法更新本地登录状态");
    await clearSession();
  } finally {
    resetting.delete(key);
  }
}

async function probe({ pt, partition, phone, useRealBrowser }) {
  const url = ptConfig[pt]?.index;
  if (!url || !partition) return null;
  const isXhs = pt === "小红书";
  if (isXhs && useRealBrowser) {
    return probeXhsChrome(partition);
  }
  const filter = isXhs ? { domain: "xiaohongshu.com" } : { url };
  const cookies = await session.fromPartition(partition).cookies.get(filter);
  const verdict = evaluateLoginCookies(pt, cookies);
  if (isXhs ? !cookies.length : !verdict.loggedIn) return { loggedIn: false };
  await applyAccountProxyForTask({ pt, partition, phone });
  const result = pt === "视频号"
    ? await probeSphSession(partition)
    : { ok: true, loggedIn: await probeCreatorLogin(pt, partition) };
  return result.ok ? { loggedIn: result.loggedIn, expireMs: verdict.expireMs } : null;
}

export function verifyLogin(account) {
  const key = loginCheckKey(account);
  if (resetting.has(key)) return Promise.resolve(getLoginCheck(key));
  if (pending.has(key)) return pending.get(key);
  let timer;
  const work = Promise.race([
    probe(account).catch(() => null),
    new Promise(resolve => {
      timer = setTimeout(() => resolve(null), account.useRealBrowser ? 40000 : 20000);
    }),
  ]).then(result => {
    clearTimeout(timer);
    // 排队期间若平台明确报告掉线，不允许旧请求覆盖新状态。
    if (pending.get(key) !== work) return getLoginCheck(key);
    pending.delete(key);
    const status = typeof result?.loggedIn !== "boolean" ? "error" : result.loggedIn ? "valid" : "invalid";
    return save(key, loginCheckRecord(status, result?.expireMs));
  });
  pending.set(key, work);
  notify(key, { status: "checking" });
  return work;
}

// GUI 只放行已通过的账号。自动化入口及到点任务缺少有效记录时先做在线验证。
export async function checkPublishLogin(account, allowProbe) {
  if (!account.partition || !ptConfig[account.pt]?.index) {
    return { loginCheckBlocked: true, loginRequired: false, message: "缺少有效的平台或账号，无法验证登录" };
  }
  const key = loginCheckKey(account);
  let record = getLoginCheck(key);
  if (record?.status !== "valid" && allowProbe) record = await verifyLogin(account);
  if (record?.status === "valid" && record.expiresAt > Date.now()) return null;
  const invalid = record?.status === "invalid";
  return {
    loginCheckBlocked: true, loginRequired: invalid,
    message: invalid ? "登录已失效，请重新登录后再发布" :
      record?.status === "error" ? "无法确认登录状态，请重新验证后再发布" : "请先完成登录验证再发布",
  };
}

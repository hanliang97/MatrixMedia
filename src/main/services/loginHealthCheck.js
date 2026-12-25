"use strict";

/**
 * 登录态体检与失效告警（任务书 A-1）。
 *
 * 目标：定时巡检账号树全部账号的登录态，valid→invalid 转变时发一次系统通知，
 * 消灭「发布时才发现掉登录」的痛点。
 *
 * 复用现有登录态判定，不新造规则：
 *   - 主路径复用 getCookie 的 `cli accounts --json` 子进程（读磁盘真实登录态，
 *     避免 GUI 进程内 session 内存副本陈旧导致误报；含视频号真实探测）；
 *   - 子进程失败时回退 runAccountsCli 的 probeLogin。小红书只读取对应浏览器的
 *     验证结果，待验证不计入连续掉线次数。
 *
 * 状态机（每账号一条记录，持久化到 userData/data/loginHealth.json）：
 *   lastStatus: 'unknown' | 'valid' | 'invalid'
 *   - 探测已登录                → valid，consecutiveFails 清零，记录 lastValidAt；
 *                                 invalid→valid 仅记录（recovered），不发通知；
 *   - 探测明确未登录 / 探测失败 → consecutiveFails + 1，达到阈值（连续 2 轮）才判
 *                                 invalid（防单次抖动误报）；valid→invalid 转变时
 *                                 发一次系统通知，之后持续 invalid 不再轰炸；
 *   - 账号有发布任务在跑         → 本轮跳过，状态原样保留。
 *
 * 仅 GUI 模式启动（main/index.js onAppReady），CLI 模式不启动。
 */

import fs from "fs";
import path from "path";
import { app, ipcMain, Notification } from "electron";
import { listAllAccountRecords } from "./accountLookup.js";
import { fetchFreshLoginRows } from "./getCookie.js";
import { probeLogin } from "../cli/runAccountsCli.js";
import { isPublishTaskActiveForPartition } from "./puppeteerFile.js";
import {
  loginPartitionOf,
  recordAccountNameOf,
} from "../../shared/accountIdentity.js";
import { loginCheckKey } from "../../shared/loginCheck.js";

/** 巡检周期（默认 30 分钟一轮） */
export const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;
/** 首轮延迟（避开启动高峰） */
export const FIRST_ROUND_DELAY_MS = 60 * 1000;
/** 连续失败多少轮才判定失效（防单次抖动误报） */
export const INVALID_AFTER_CONSECUTIVE_FAILS = 2;

/** 登录态健康文件路径：userData/data/loginHealth.json */
export function healthStateFilePath(userDataDir) {
  return path.join(userDataDir, "data", "loginHealth.json");
}

function emptyHealthState() {
  return { version: 1, updatedAt: 0, accounts: {} };
}

/** 读取健康状态；文件缺失 / 损坏时返回空状态（不抛错） */
export function loadHealthState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyHealthState();
    if (!parsed.accounts || typeof parsed.accounts !== "object") {
      return emptyHealthState();
    }
    return {
      version: 1,
      updatedAt: Number(parsed.updatedAt) || 0,
      accounts: parsed.accounts,
    };
  } catch (_) {
    return emptyHealthState();
  }
}

/** 原子写：先写 tmp 再 rename，避免进程崩溃留下半个 JSON */
export function saveHealthStateAtomic(filePath, state) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

/**
 * 状态机：把一次探测结果应用到账号条目上（纯函数，便于测试）。
 *
 * @param {object|null} entry 上次条目；null 表示首次巡检
 * @param {{ ok:boolean, loggedIn?:boolean, reason?:string }} probe
 *   ok=false 表示探测本身失败（窗口/子进程异常等），ok=true 时 loggedIn 为判定结论
 * @param {number} nowMs
 * @returns {{ entry:object, event:null|'became-invalid'|'recovered' }}
 */
export function applyProbeToEntry(entry, probe, nowMs) {
  const base = {
    pt: (entry && entry.pt) || "",
    phone: (entry && entry.phone) || "",
    partition: (entry && entry.partition) || "",
    lastStatus: (entry && entry.lastStatus) || "unknown",
    lastCheckedAt: (entry && entry.lastCheckedAt) || 0,
    lastValidAt: (entry && entry.lastValidAt) || 0,
    consecutiveFails: Number(entry && entry.consecutiveFails) || 0,
    lastReason: (entry && entry.lastReason) || "",
  };
  const next = { ...base, lastCheckedAt: nowMs };

  if (probe?.verificationPending) {
    next.lastStatus = "unknown";
    next.lastReason = probe.reason;
    next.consecutiveFails = 0;
    return { entry: next, event: null };
  }

  if (probe && probe.ok && probe.loggedIn) {
    next.consecutiveFails = 0;
    next.lastValidAt = nowMs;
    next.lastReason = "";
    // invalid→valid：恢复只记录不通知
    const event = base.lastStatus === "invalid" ? "recovered" : null;
    next.lastStatus = "valid";
    return { entry: next, event };
  }

  // 明确未登录（ok && !loggedIn）与探测失败（!ok）同等计一次失败证据
  next.consecutiveFails = base.consecutiveFails + 1;
  next.lastReason = String((probe && probe.reason) || "");
  if (
    next.consecutiveFails >= INVALID_AFTER_CONSECUTIVE_FAILS &&
    base.lastStatus !== "invalid"
  ) {
    next.lastStatus = "invalid";
    return { entry: next, event: "became-invalid" };
  }
  // 未达阈值保持原状态（如 valid 挂起一轮不立即判死）；已 invalid 保持 invalid
  return { entry: next, event: null };
}

/**
 * 跑一轮巡检（依赖注入，便于测试）。
 *
 * @param {object} deps
 * @param {() => Array<object>} deps.listAccounts 账号树全部账号记录
 * @param {(accounts:Array<object>) => Promise<Map<string,{ok,loggedIn,reason}>>}
 *   deps.probeAccounts 返回 loginCheckKey → 探测结果
 * @param {(partition:string) => boolean} deps.isAccountBusy 是否有发布任务在跑
 * @param {string} deps.statePath 健康状态文件路径
 * @param {(info:object) => void} deps.notify valid→invalid 告警回调
 * @param {number} [deps.nowMs]
 * @returns {Promise<{checked:number, skipped:number, events:Array<object>}>}
 */
export async function runHealthCheckRound(deps) {
  const nowMs = Number(deps.nowMs) || Date.now();
  const state = loadHealthState(deps.statePath);
  const accounts = (deps.listAccounts() || [])
    .map((record) => ({
      record,
      pt: String(record.pt || "").trim(),
      phone: String(record.phone || "").trim(),
      accountName: recordAccountNameOf(record) || String(record.phone || ""),
      partition: loginPartitionOf(record),
      useRealBrowser: Boolean(record.useRealBrowser),
    }))
    .filter((a) => a.pt && a.partition);

  const busy = accounts.filter((a) => deps.isAccountBusy(a.partition));
  const busySet = new Set(busy.map((a) => a.partition));
  // 同一账号跨分组去重，小红书的两种浏览器分别巡检。发布占用仍按账号分区判断。
  const seenKeys = new Set();
  const targets = accounts.filter((a) => {
    const key = loginCheckKey(a);
    if (busySet.has(a.partition) || seenKeys.has(key)) {
      return false;
    }
    seenKeys.add(key);
    return true;
  });

  const probeMap = (await deps.probeAccounts(targets)) || new Map();

  const events = [];
  for (const target of targets) {
    const key = loginCheckKey(target);
    const probe = probeMap.get(key) || {
      ok: false,
      reason: "本轮未取得探测结果",
    };
    const prev = state.accounts[key] || null;
    const { entry, event } = applyProbeToEntry(prev || target, probe, nowMs);
    // 记录里的 pt/phone/partition 以账号树最新值为准（账号可能改名）
    entry.pt = target.pt;
    entry.phone = target.phone;
    entry.partition = target.partition;
    entry.accountName = target.accountName;
    state.accounts[key] = entry;
    if (event) {
      events.push({ type: event, ...target, reason: entry.lastReason });
    }
  }

  state.updatedAt = nowMs;
  saveHealthStateAtomic(deps.statePath, state);

  for (const ev of events) {
    if (ev.type === "became-invalid") {
      deps.notify(ev);
    } else if (ev.type === "recovered") {
      console.log(
        `[loginHealth] ${ev.pt} ${ev.accountName} 登录态已恢复（不通知）`
      );
    }
  }
  return { checked: targets.length, skipped: busy.length, events };
}

/** 组装 GUI 真实依赖：账号树 + getCookie 子进程探测（失败回退进程内探测） */
function buildGuiDeps({ focusMainWindow } = {}) {
  const statePath = healthStateFilePath(app.getPath("userData"));
  return {
    statePath,
    listAccounts: () => listAllAccountRecords(),
    isAccountBusy: (partition) => isPublishTaskActiveForPartition(partition),
    async probeAccounts(accounts) {
      const map = new Map();
      // 主路径：子进程读磁盘真实登录态（GUI 内存副本可能陈旧）
      const rows = await fetchFreshLoginRows();
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!row || !row.partition) continue;
          const reason = String(row.reason || "");
          map.set(loginCheckKey(row), {
            verificationPending: row.verificationPending,
            // 「查询失败:」前缀是探测异常而非判定结论，按探测失败计
            ok: !reason.startsWith("查询失败"),
            loggedIn: Boolean(row.loggedIn),
            reason,
          });
        }
        return map;
      }
      // 回退：进程内逐账号探测（与 GUI getCookie 回退路径同源）
      for (const account of accounts) {
        try {
          const verdict = await probeLogin(account.record);
          const reason = String((verdict && verdict.reason) || "");
          map.set(loginCheckKey(account), {
            verificationPending: verdict?.verificationPending,
            ok: !reason.startsWith("查询失败"),
            loggedIn: Boolean(verdict && verdict.loggedIn),
            reason,
          });
        } catch (e) {
          map.set(loginCheckKey(account), {
            ok: false,
            reason: (e && e.message) || String(e),
          });
        }
      }
      return map;
    },
    notify(info) {
      try {
        const notification = new Notification({
          title: "登录态失效提醒",
          body: `【${info.pt}】${info.accountName} 登录已失效，请重新登录后再发布`,
        });
        notification.on("click", () => {
          if (typeof focusMainWindow === "function") focusMainWindow();
        });
        notification.show();
      } catch (e) {
        console.warn("[loginHealth] 发送系统通知失败:", e && e.message);
      }
    },
  };
}

let started = false;
let intervalTimer = null;
let firstTimer = null;

/**
 * 启动定时巡检（仅 GUI 模式调用；重复调用幂等）。
 * @param {{ intervalMs?:number, firstDelayMs?:number, focusMainWindow?:Function }} [options]
 * @returns {() => void} 停止函数
 */
export function startLoginHealthCheck(options = {}) {
  if (started) return stopLoginHealthCheck;
  started = true;
  const deps = buildGuiDeps(options);
  const intervalMs = Number(options.intervalMs) || DEFAULT_INTERVAL_MS;
  const firstDelayMs =
    options.firstDelayMs != null
      ? Number(options.firstDelayMs)
      : FIRST_ROUND_DELAY_MS;

  ipcMain.handle("login-health:get", async () => {
    return loadHealthState(deps.statePath);
  });

  const runRound = () => {
    runHealthCheckRound(deps).catch((e) => {
      console.error("[loginHealth] 巡检轮次执行失败:", e && e.message);
    });
  };
  // 首巡延迟避开启动高峰
  firstTimer = setTimeout(() => {
    firstTimer = null;
    runRound();
    intervalTimer = setInterval(runRound, intervalMs);
  }, firstDelayMs);

  console.log(
    `[loginHealth] 登录态巡检已启动：首轮 ${Math.round(
      firstDelayMs / 1000
    )}s 后，之后每 ${Math.round(intervalMs / 60000)}min 一轮`
  );
  return stopLoginHealthCheck;
}

export function stopLoginHealthCheck() {
  if (firstTimer) {
    clearTimeout(firstTimer);
    firstTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
  started = false;
}

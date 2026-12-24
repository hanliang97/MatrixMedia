"use strict";

import { ipcMain, app, BrowserWindow, dialog } from "electron";
import puppeteerCore from "puppeteer-core";
import { addExtra } from "puppeteer-extra";
import pie from "puppeteer-in-electron";
import { installSameSitePopupPolicy } from "./windowNavigationGuard.js";
import path from "path";
import fs from "fs";
import publishToutiaoArticle from "./upLoad/ttArticle.js";
import Type from "./Type";
import { UPLOAD_WINDOW_AUTO_CLOSE_MS } from "./upLoad/uploadTimeouts.js";
import { skipCloseConfirmation } from "./upLoad/closeWindow.js";
import { applyAccountProxyForTask } from "./proxyConfig.js";
import {
  applyXhsConservativePublishOptions,
  getPublishAttemptLimit,
  isXhsPlatform,
} from "../../shared/xhsPublishPolicy.js";
import { resolveChromePath } from "./chromeConfig.js";
import xhsChromeHandler from "./upLoad/xhsChrome.js";
import { isNewGzhEditor, isPlatformLoginUrl } from "../../shared/platformPageState.js";
import {
  DEVTOOLS_PROTOCOL_TIMEOUT_MS,
  readDevToolsVersion,
} from "./devToolsEndpoint.js";
import { canonicalAccountPartition } from "../../shared/accountPartition.js";
import { normalizeVideoMetadata } from "../../shared/videoMetadata.js";
import { capturePublishFailureScreenshot } from "./upLoad/failureScreenshot.js";
import { resolvePublishCompletion } from "../../shared/publishResult.js";
import { emitActivityEvent } from "./activityEvents.js";
import { trackPublishTask } from "./publishReconcile.js";
import {
  getBjhArticleCoverPath,
  getBjhArticleTitle,
  validateBjhTitle,
} from "../../shared/articleContent.js";

/**
 * 活动中心埋点（仅事件上报，不改变任务行为/回执/退出码）：
 * 登录态巡检等内部任务（pt 带「状态/登录」后缀）不进活动中心。
 */
function shouldReportActivity(data) {
  const pt = String((data && data.pt) || "");
  if (!pt) return false;
  return !pt.includes("状态") && !pt.includes("登录");
}

function activityBaseOf(data) {
  const d = (data && data.data) || {};
  return {
    recordId: data && data.recordId != null ? data.recordId : null,
    taskId: data && data.taskId != null ? data.taskId : null,
    pt: String((data && data.pt) || ""),
    title: String(
      d.title || (data && (data.title || data.bookName || data.textOtherName)) || ""
    ),
    phone: String((data && data.phone) || ""),
  };
}

/** 包装 transport：终态回执（done/noLogin）透传前同步上报活动中心 */
function wrapActivityTransport(data, transport) {
  if (!shouldReportActivity(data)) return transport;
  if (!transport || typeof transport.reply !== "function") return transport;
  return {
    onStart: transport.onStart,
    reply(channel, ...args) {
      try {
        if (channel === "puppeteerFile-done") {
          const payload = args[0] || {};
          const status = payload.skipped
            ? "skipped"
            : resolvePublishCompletion(payload).recordStatus;
          emitActivityEvent({
            kind: "done",
            ...activityBaseOf(data),
            status,
            message: String(payload.message || ""),
          });
        } else if (channel === "puppeteer-noLogin") {
          emitActivityEvent({
            kind: "done",
            ...activityBaseOf(data),
            status: "login_required",
            message: String((args[0] && args[0].message) || "登录态异常或未登录"),
          });
        }
      } catch (e) {
        console.warn("[activity] 完成事件上报失败:", e && e.message);
      }
      return transport.reply(channel, ...args);
    },
  };
}

import {
  listActivePublishWindows,
  registerPublishWindow,
  showPublishWindow,
} from "./publishWindowRegistry.js";

function getSafeUserDataDir() {
  try {
    return app && typeof app.getPath === "function"
      ? app.getPath("userData")
      : "";
  } catch (_) {
    return "";
  }
}

function getSafePushDataDir() {
  try {
    if (app && typeof app.getPath === "function") {
      const documents = app.getPath("documents");
      if (documents) {
        return path.join(documents, "MatrixMedia", "data", "pushData");
      }
    }
  } catch (_) {}
  return "";
}
import { reserveNativeScheduleTask, finishNativeScheduleTask } from "./nativeScheduleGuard.js";

import StealthPlugin from "puppeteer-extra-plugin-stealth";

const puppeteer = addExtra(puppeteerCore);

/**
 * 连接 Electron 的 DevTools 端点，并带上 protocolTimeout。
 * 拿不到端口/端点时退回 puppeteer-in-electron 原实现（行为与上游一致）。
 */
async function connectDevTools(appRef, puppeteerNs) {
  let port = "";
  try {
    port = appRef.commandLine.getSwitchValue("remote-debugging-port");
  } catch (_) {
    port = "";
  }
  if (!port) return pie.connect(appRef, puppeteerNs);
  try {
    await appRef.whenReady;
    const json = await readDevToolsVersion(port);
    if (!json || !json.webSocketDebuggerUrl) throw new Error("无 webSocketDebuggerUrl");
    return await puppeteerNs.connect({
      browserWSEndpoint: json.webSocketDebuggerUrl,
      defaultViewport: null,
      protocolTimeout: DEVTOOLS_PROTOCOL_TIMEOUT_MS,
    });
  } catch (e) {
    console.warn(
      `[puppeteer] 带 protocolTimeout 的连接失败，退回默认连接: ${e?.message || e}`
    );
    return pie.connect(appRef, puppeteerNs);
  }
}
puppeteer.use(StealthPlugin());

/**
 * IPC 事件适配为与 CLI 共用的 transport（仅依赖 .reply）
 */
export function createIpcTransport(ipcEvent) {
  return {
    reply(channel, ...args) {
      ipcEvent.reply(channel, ...args);
    },
  };
}

export function createPuppeteerTaskRuntime({ runTask }) {
  // 两类发布各自串行。未指定类型的旧视频任务和状态查询沿用原队列。
  const video = { queue: [], active: null };
  const article = { queue: [], active: null };
  const lanes = [video, article];

  const notifyFinish = (task) => {
    try {
      if (typeof task.userOnFinish === "function") task.userOnFinish();
    } catch (error) {
      console.error("发布结束回调失败:", error);
    }
  };
  const replyFailure = (task, message, interrupted = false) => {
    try {
      task.transport.reply("puppeteerFile-done", {
        ...task.data, status: false, message, ...(interrupted ? { interrupted } : {}),
      });
    } catch (error) {
      console.error("发送发布失败回执失败:", error);
    }
  };
  const cancelQueued = (task, reason) => {
    replyFailure(task, reason, true);
    notifyFinish(task);
  };

  const processNextTask = (lane) => {
    if (lane.active) return;
    const next = lane.queue.shift();
    if (!next) return;
    let cancelHandler = null;
    let doneCalled = false;
    const runtimeTask = {
      ...next,
      setCancelHandler(handler) {
        cancelHandler = handler;
      },
    };
    const queueDone = () => {
      if (doneCalled) return;
      doneCalled = true;
      notifyFinish(next);
      lane.active = null;
      processNextTask(lane);
    };
    const failTask = (error) => {
      if (doneCalled) return;
      replyFailure(next, error?.message || "发布任务执行失败");
      queueDone();
    };
    runtimeTask.cancel = (reason) => {
      try {
        if (typeof cancelHandler === "function") cancelHandler(reason);
        else {
          replyFailure(next, reason, true);
          queueDone();
        }
      } catch (error) {
        failTask(error);
      }
    };
    lane.active = runtimeTask;
    try {
      runtimeTask.transport?.onStart?.();
      // doUpload 返回只表示已安排开窗，真正结束由回执或取消触发。
      Promise.resolve(runTask(runtimeTask, queueDone)).catch(failTask);
    } catch (error) {
      failTask(error);
    }
  };

  const partitionOfTaskData = (data) =>
    data && data.partition
      ? canonicalAccountPartition(
          data.partition,
          String(data.pt || "").replace(/状态$/, "")
        )
      : "";

  return {
    enqueueTask(data, transport, userOnFinish) {
      const lane = data?.textType === "article" ? article : video;
      lane.queue.push({ data, transport, userOnFinish });
      processNextTask(lane);
    },
    /**
     * 只读查询：某 partition 是否有排队中 / 执行中的任务。
     * 供登录态巡检避开发布中的账号，不改变任何任务行为。
     */
    hasTaskForPartition(partition) {
      const target = String(partition || "");
      if (!target) return false;
      return lanes.some(({ active, queue }) =>
        partitionOfTaskData(active?.data) === target ||
        queue.some((item) => partitionOfTaskData(item.data) === target)
      );
    },
    cancelPuppeteerTasks(reason = "上传任务已主动中断") {
      // 先清空两边的等待项，避免取消执行中任务时同步启动下一项。
      const removed = lanes.flatMap((lane) => lane.queue.splice(0));
      const running = lanes.map((lane) => lane.active).filter(Boolean);
      const queued = removed.length;
      const active = running.length;
      for (const task of running) task.cancel(reason);
      for (const task of removed) cancelQueued(task, reason);
      return {
        active,
        queued,
        total: active + queued,
      };
    },
    cancelPuppeteerTaskById(taskId, reason = "上传任务已主动中断") {
      if (taskId == null) {
        return { cancelled: false, scope: "none" };
      }
      for (const { active, queue } of lanes) {
        if (active?.data?.taskId === taskId) {
          active.cancel(reason);
          return { cancelled: true, scope: "active" };
        }
        const idx = queue.findIndex((item) => item.data?.taskId === taskId);
        if (idx < 0) continue;
        cancelQueued(queue.splice(idx, 1)[0], reason);
        return { cancelled: true, scope: "queued" };
      }
      return { cancelled: false, scope: "none" };
    },
    getQueueSize() {
      return video.queue.length + article.queue.length;
    },
    isBusy() {
      return lanes.some((lane) => lane.active !== null);
    },
  };
}

const puppeteerTaskRuntime = createPuppeteerTaskRuntime({
  runTask(task, queueDone) {
    // 活动中心：任务真正开始执行时上报（排队期间不上报，避免虚假「执行中」）
    if (shouldReportActivity(task.data)) {
      emitActivityEvent({
        kind: "started",
        ...activityBaseOf(task.data),
        status: "running",
        message: "发布任务开始执行",
      });
    }
    return doUpload(task.data, task.transport, queueDone, task);
  },
});

function enqueueTask(data, transport, userOnFinish) {
  const untrack = trackPublishTask(data);
  puppeteerTaskRuntime.enqueueTask(
    data,
    wrapActivityTransport(data, transport),
    () => {
      untrack();
      if (typeof userOnFinish === "function") userOnFinish();
    }
  );
}

export function cancelPuppeteerTasks(reason) {
  return puppeteerTaskRuntime.cancelPuppeteerTasks(reason);
}

export function cancelPuppeteerTaskById(taskId, reason) {
  return puppeteerTaskRuntime.cancelPuppeteerTaskById(taskId, reason);
}

let openPublishWindows = new Set();

// 跟踪小红书真实 Chrome 浏览器实例，
// 避免重新发布时因 userDataDir 被上一次的 Chrome 锁定而打开 about:blank。
let _lastXhsRealChromeBrowser = null;
let _lastXhsRealChromePid = null;

export function hasActivePublishTasks() {
  return (
    puppeteerTaskRuntime.isBusy() ||
    puppeteerTaskRuntime.getQueueSize() > 0 ||
    openPublishWindows.size > 0
  );
}

/**
 * 只读查询：某账号分区是否有排队中 / 执行中的发布任务。
 * 供登录态巡检（loginHealthCheck）避开发布中的账号；不触碰任务行为。
 * 传入的 partition 需为标准形态（账号树经 buildAccountPartitionOf 产出即为标准形态）。
 */
export function isPublishTaskActiveForPartition(partition) {
  return puppeteerTaskRuntime.hasTaskForPartition(partition);
}

function isExpectedPublishUrl(data, currentUrl) {
  if (data && data.pt === "知乎" && data.textType === "article") {
    try {
      const url = new URL(currentUrl);
      return url.origin === "https://zhuanlan.zhihu.com" && /^\/(write|p\/\d+\/edit)\/?$/.test(url.pathname);
    } catch (_) { return false; }
  }
  if (data && data.pt === "公众号" && data.textType === "article") {
    try {
      const url = new URL(currentUrl);
      if (url.origin !== "https://mp.weixin.qq.com") return false;
      if (url.pathname === "/" || url.pathname === "/cgi-bin/home") return true;
      return url.pathname === "/cgi-bin/appmsg" && url.searchParams.get("action") === "edit";
    } catch (_) { return false; }
  }
  if (currentUrl === data.url) return true;
  if (data && data.pt === "掘金") {
    try {
      const current = new URL(currentUrl);
      const expected = new URL(data.url);
      return (
        current.origin === expected.origin &&
        current.pathname.indexOf("/editor/drafts") === 0
      );
    } catch (_) {
      return (
        String(currentUrl || "").indexOf("https://juejin.cn/editor/drafts") ===
        0
      );
    }
  }
  if (data && data.pt === "头条" && data.textType === "article") {
    try {
      const current = new URL(currentUrl);
      const expected = new URL(data.url);
      return current.origin === expected.origin && current.pathname === expected.pathname;
    } catch (_) { return false; }
  }
  // 百家号上传页 baidu 经常追加/重排 query（app_id、登录态参数等），strict === 会一直
  // 走 URL 不匹配的重试关窗分支，导致 bjh handler 一次都进不去、日志也不会出现。
  // 改成 origin + /builder/rc/edit 前缀匹配。
  if (data && data.pt === "百家号") {
    try {
      const current = new URL(currentUrl);
      const expected = new URL(data.url);
      return (
        current.origin === expected.origin &&
        current.pathname.indexOf("/builder/rc/edit") === 0
      );
    } catch (_) {
      return (
        String(currentUrl || "").indexOf(
          "https://baijiahao.baidu.com/builder/rc/edit"
        ) === 0
      );
    }
  }
  if (data && data.pt === "番茄视频") {
    try {
      const current = new URL(currentUrl);
      const expected = new URL(data.url);
      return (
        current.origin === expected.origin &&
        current.pathname.indexOf("/fqvideo/home/publish-video") === 0
      );
    } catch (_) {
      return (
        String(currentUrl || "").indexOf(
          "https://pugc.yueduwuxian.com/fqvideo/home/publish-video"
        ) === 0
      );
    }
  }
  if (data && data.pt === "番茄视频状态") {
    try {
      const current = new URL(currentUrl);
      return (
        current.origin === "https://pugc.yueduwuxian.com" &&
        current.pathname.indexOf("/fqvideo/home/video-list") === 0
      );
    } catch (_) {
      return (
        String(currentUrl || "").indexOf(
          "https://pugc.yueduwuxian.com/fqvideo/home/video-list"
        ) === 0
      );
    }
  }
  return false;
}

/**
 * 注册渲染进程 `puppeteerFile` IPC，与历史行为一致
 */
export function registerPuppeteerIpc() {
  ipcMain.on("puppeteerFile", async (event, args) => {
    enqueueTask(args, createIpcTransport(event));
  });
  ipcMain.on("puppeteerFile:cancelAll", (event, args = {}) => {
    const result = cancelPuppeteerTasks(args.reason);
    event.reply("puppeteerFile:cancelAll-done", result);
  });
  ipcMain.handle("publish:list-active-windows", () =>
    listActivePublishWindows({
      userDataDir: getSafeUserDataDir(),
      pushDataDir: getSafePushDataDir(),
    })
  );
  ipcMain.handle("publish:show-window", (_event, query) =>
    showPublishWindow(query || {}, {
      userDataDir: getSafeUserDataDir(),
      pushDataDir: getSafePushDataDir(),
      appRef: app,
    })
  );
}

/**
 * CLI 或其它主进程代码直接调用，与 IPC 共用同一套上传逻辑
 * @param {object} data 与 `ipcRenderer.send("puppeteerFile", data)` 相同结构
 * @param {{ reply: (channel: string, ...args: any[]) => void, onStart?: () => void }} transport
 * @param {() => void} [onFinish] 任务结束时回调（如视频队列）
 */
export function runPuppeteerTask(data, transport, onFinish) {
  enqueueTask(data, transport, onFinish);
}

export function normalizePuppeteerVideoTaskData(data) {
  if (data.textType && data.textType !== "local") return data;
  const metadata = normalizeVideoMetadata(data.data, data.pt);
  data.data = {
    ...(data.data || {}),
    title: metadata.title,
    description: metadata.description,
    shortTitle: metadata.shortTitle,
    tags: metadata.tags,
    ...metadata.legacy,
  };
  return data;
}

async function doUpload(data, transport, queueDone, runtimeTask) {
  data = applyXhsConservativePublishOptions(data);
  normalizePuppeteerVideoTaskData(data);
  const isBjhArticle = data.pt === "百家号" && data.textType === "article";
  if (isBjhArticle) {
    try {
      const title = validateBjhTitle(getBjhArticleTitle(data));
      if (!getBjhArticleCoverPath(data)) {
        throw new Error("百家号文章封面图片为必选，请选择封面图片");
      }
      data.data = { ...(data.data || {}), title };
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      try {
        transport.reply("puppeteerFile-done", {
          ...data,
          status: false,
          message: `百家号文章校验失败：${message}`,
        });
      } catch (replyError) {
        console.error("百家号文章校验失败回执发送失败:", replyError);
      } finally {
        if (queueDone) queueDone();
      }
      return;
    }
  }
  // partition 规整为标准形态而非简单 split("-")[0]：旧写法会把平台后缀一起截掉
  // （persist:测试-2视频号 → persist:测试），发布落到没有登录态的空分区。
  // pt 可能带「状态」后缀（登录态巡检任务），规整前先去掉。
  data.partition = canonicalAccountPartition(
    data.partition,
    String(data.pt || "").replace(/状态$/, "")
  );
  const isXhsTask = isXhsPlatform(data.pt);
  if (data.nativeScheduleAt || data.scheduleMode === "native") {
    try {
      const reservation = reserveNativeScheduleTask(data, path.join(app.getPath("userData"), "native-schedule-attempts"));
      if (!reservation.ok) {
        transport.reply("puppeteerFile-done", { ...data, status: true, needsAttention: true,
          duplicate: true, nativeScheduleVerified: false, message: reservation.message });
        if (queueDone) queueDone();
        return;
      }
    } catch (error) {
      transport.reply("puppeteerFile-done", { ...data, status: false,
        message: `无法建立原生排期防重记录，已停止上传：${error.message}` });
      if (queueDone) queueDone();
      return;
    }
  }
  const isToutiaoArticle = data.pt === "头条" && data.textType === "article";
  const isZhihuArticle = data.pt === "知乎" && data.textType === "article";
  const isGzhArticle = data.pt === "公众号" && data.textType === "article";
  const loadBeforeConnect = isToutiaoArticle || isGzhArticle;
  const maxRetries = getPublishAttemptLimit(data, 5);
  let currentAttempt = 0;
  let finished = false;
  let activeBrowser = null;
  let activeWin = null;
  let activePage = null;
  let autoCloseTimer = null;
  let actionCheckTimer = null;
  const retryDelay = 1000;

  const safeReply = (channel, payload) => {
    if (finished) return false;
    try {
      transport.reply(channel, payload);
      return true;
    } catch (err) {
      console.error(`发送 ${channel} 事件失败:`, err);
      return false;
    }
  };

  const cleanupTaskResources = () => {
    if (actionCheckTimer) {
      clearTimeout(actionCheckTimer);
      actionCheckTimer = null;
    }
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    if (activeBrowser) {
      try {
        activeBrowser.disconnect();
      } catch (e) {
        console.error("兜底断开浏览器连接失败:", e);
      }
    }
    activeBrowser = null;
    activePage = null;
  };

  const finishOnce = () => {
    if (finished) return;
    finished = true;
    try { finishNativeScheduleTask(data); }
    catch (error) { console.warn("原生排期防重记录保留，需人工核对：", error.message); }
    cleanupTaskResources();
    if (queueDone) queueDone();
  };

  const closePublishWinProgrammatically = (win) => {
    if (win && !win.isDestroyed()) {
      win._mmClosedByProgram = true;
    }
    skipCloseConfirmation(win);
    if (win && !win.isDestroyed()) win.close();
  };

  const createAttemptTransport = (win) => ({
    reply(channel, ...args) {
      if (finished || (win && win !== activeWin)) return false;
      const payload = args[0];
      if (channel !== "puppeteerFile-done") return transport.reply(channel, ...args);
      if (
        payload &&
        payload.status === false &&
        !payload.skipped && !payload.publishAbnormal
      ) {
        const err = new Error(payload.message || "平台上传失败");
        err._mmUploadFailurePayload = payload;
        throw err;
      }
      // 包括发布异常在内的终态只交付一次。即使接收端已关闭，也不能重试提交。
      const replied = safeReply(channel, payload);
      finishOnce();
      return replied;
    },
  });

  // 平台脚本正常返回却未回执时，提交结果未知，禁止再开窗重传。
  const finishWithoutReceipt = (win) => {
    if (finished || (win && win !== activeWin)) return;
    const draft = data.publishMode === "draft" || data.publishToDraft === true;
    safeReply("puppeteerFile-done", {
      ...data, status: true, needsAttention: true, noRetry: true,
      ...(draft
        ? { outcome: "draft_unverified", draftVerified: false, draftUnverified: true }
        : { outcome: "publish_abnormal", publishAbnormal: true }),
      message: "平台处理结束但未收到结果，请到平台核对，避免重复提交",
    });
    finishOnce();
    if (win && data.closeWindowAfterPublish !== false) closePublishWinProgrammatically(win);
  };

  // 小红书 + 真实 Chrome 浏览器发布（替代 Electron BrowserWindow）
  let _xhsRealChromeFallback = false;

  /**
   * 任务终结前截一张发布页，作为失败原因的证据。
   *
   * 这些分支（URL 不匹配 / 页面异常 / 拿不到处理器）里 page 往往已经失效或窗口
   * 正在关闭：capturePublishFailureScreenshot 内部先用 page 试 CDP 截图，
   * 失败/超时再回退到 activeWin 的 webContents.capturePage()，绝不抛错。
   */
  const snapshotForFailure = () =>
    capturePublishFailureScreenshot(activePage, data, { window: activeWin });

  /** 带截图路径的失败回执（没有截到图时不带该字段） */
  const replyFailureWithShot = async (payload) => {
    const shot = await snapshotForFailure();
    safeReply("puppeteerFile-done", {
      ...payload,
      ...(shot ? { failScreenshot: shot } : {}),
    });
  };

  const runXhsRealChrome = async () => {
    if (finished) return;
    let realBrowser = null;

    // 使用独立的持久化 userDataDir：
    // - 不能用用户真实 Chrome 目录（Chrome 禁止默认目录开 remote-debugging）
    // - 不能用临时目录（每次丢失登录态）
    // - 用 app userData 下的固定目录，首次登录后 cookie 持久保存，后续发布自动复用
    const chromeDataDir = path.join(
      app.getPath("userData"),
      "chrome-xhs-profile"
    );

    try {
      // 1. 获取 Chrome 路径
      const chromePath = resolveChromePath();
      if (!chromePath) {
        console.error(
          "[xhs-chrome] 未找到 Chrome 浏览器，回退到 Electron 窗口模式"
        );
        _xhsRealChromeFallback = true;
        return createWindowAndAttempt();
      }
      console.log("[xhs-chrome] 使用 Chrome:", chromePath);

      // 2. 代理配置
      await applyAccountProxyForTask({
        partition: data.partition,
        phone: data.phone,
        pt: data.pt,
      });

      // 2.5 关闭上一次遗留的 Chrome 实例，释放 userDataDir 的 profile 锁。
      //     否则 puppeteerCore.launch 会因 profile 被占而打开 about:blank。
      if (_lastXhsRealChromePid) {
        console.log(
          "[xhs-chrome] 检测到上次遗留的 Chrome 进程 PID=" +
            _lastXhsRealChromePid +
            "，先关闭..."
        );
        try {
          process.kill(_lastXhsRealChromePid);
        } catch (e) {
          console.warn(
            "[xhs-chrome] 关闭上次 Chrome 进程失败（可能已退出）:",
            e?.message || e
          );
        }
        _lastXhsRealChromePid = null;
        _lastXhsRealChromeBrowser = null;
        // 等待 Chrome 进程完全退出并释放 profile 锁
        await new Promise((r) => setTimeout(r, 1500));
      }
      // 兜底：即使没有保存 PID（用户手动关了 Chrome 但锁文件未清理），
      // 也尝试删除 SingletonLock 文件，防止 Chrome 启动后无法使用该 profile。
      try {
        const lockFile = path.join(chromeDataDir, "SingletonLock");
        if (fs.existsSync(lockFile)) {
          fs.unlinkSync(lockFile);
          console.log("[xhs-chrome] 已清理残留的 SingletonLock 文件");
        }
      } catch (e) {
        console.warn("[xhs-chrome] 清理 SingletonLock 失败:", e?.message || e);
      }

      // 3. 启动真实 Chrome
      //    关键：ignoreDefaultArgs: ['--enable-automation'] 去掉自动化标志，
      //    否则页面顶部会出现「Chrome 正受到自动测试软件的控制」横幅，
      //    小红书检测到后直接 401 拒绝登录态。
      realBrowser = await puppeteerCore.launch({
        executablePath: chromePath,
        headless: false,
        userDataDir: chromeDataDir,
        ignoreDefaultArgs: ["--enable-automation"],
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-blink-features=AutomationControlled",
          "--no-first-run",
          "--no-default-browser-check",
        ],
        defaultViewport: { width: 1300, height: 800 },
        protocolTimeout: DEVTOOLS_PROTOCOL_TIMEOUT_MS,
      });

      // 4. 创建 page 并注入反检测脚本
      const page =
        (await realBrowser.pages())[0] || (await realBrowser.newPage());

      // 注入反自动化检测（在页面 JS 执行前生效）
      await page.evaluateOnNewDocument(() => {
        // 抹掉 webdriver 标记
        Object.defineProperty(navigator, "webdriver", { get: () => false });
        // 补全 window.chrome
        if (!window.chrome) window.chrome = {};
        window.chrome.runtime = window.chrome.runtime || {};
      });

      // 5. 导航到发布页
      console.log("[xhs-chrome] 导航到发布页:", data.url);
      await page.goto(data.url, {
        waitUntil: "domcontentloaded",
        timeout: 60000,
      });

      // 6. 检测登录状态：如果被重定向到登录页，提示用户登录
      const LOGIN_WAIT_TIMEOUT = 5 * 60 * 1000;
      const LOGIN_CHECK_INTERVAL = 2000;
      const isOnPublishPage = (url) =>
        url && url.includes("creator.xiaohongshu.com/publish");

      let currentUrl = page.url();
      if (!isOnPublishPage(currentUrl)) {
        console.log(
          "[xhs-chrome] 未在发布页，可能未登录，当前 URL:",
          currentUrl
        );

        // 弹窗提醒用户去浏览器登录
        dialog
          .showMessageBox({
            type: "info",
            title: "小红书 - 真实浏览器登录",
            message: "请在 Chrome 浏览器中登录小红书",
            detail:
              "首次使用真实浏览器发布需要登录一次小红书创作者平台。\n登录成功后将自动继续发布，后续不再需要重复登录。\n\n最多等待 5 分钟。",
            buttons: ["知道了"],
            noLink: true,
          })
          .catch(() => {});

        // 轮询等待用户登录
        const loginStartTime = Date.now();
        let loggedIn = false;
        while (Date.now() - loginStartTime < LOGIN_WAIT_TIMEOUT) {
          await new Promise((r) => setTimeout(r, LOGIN_CHECK_INTERVAL));
          if (finished) return;
          try {
            currentUrl = page.url();
          } catch (_) {
            continue;
          }
          if (isOnPublishPage(currentUrl)) {
            loggedIn = true;
            console.log("[xhs-chrome] 用户已登录，到达发布页");
            break;
          }
          // 登录后到了创作者中心但不在发布页，帮用户跳转
          if (
            currentUrl.includes("creator.xiaohongshu.com") &&
            !currentUrl.includes("/login")
          ) {
            console.log("[xhs-chrome] 已登录，自动跳转到发布页");
            try {
              await page.goto(data.url, {
                waitUntil: "domcontentloaded",
                timeout: 30000,
              });
              if (isOnPublishPage(page.url())) {
                loggedIn = true;
                break;
              }
            } catch (_) {}
          }
        }
        if (!loggedIn) {
          throw new Error("等待登录超时（5 分钟），请登录后重试");
        }
        await new Promise((r) => setTimeout(r, 2000));
      } else {
        console.log("[xhs-chrome] 浏览器已登录，直接发布");
      }

      // 7. 执行发布
      await xhsChromeHandler(page, data, realBrowser, createAttemptTransport());
      finishWithoutReceipt();
    } catch (err) {
      console.error("[xhs-chrome] 真实浏览器发布失败:", err?.message || err);
      safeReply("puppeteerFile-done", {
        ...data,
        status: false,
        message: `真实浏览器发布失败: ${err?.message || err}`,
      });
      finishOnce();
    } finally {
      // 保存 browser 引用和 Chrome 子进程 PID，下次 runXhsRealChrome 时
      // 先杀死旧进程释放 userDataDir 的 profile 锁，避免新实例打开 about:blank。
      // 这里只断开 puppeteer ↔ Chrome 的 DevTools 连接，不杀死 Chrome 进程，
      // 让用户可以在浏览器中手动完成操作或查看结果。
      if (realBrowser) {
        _lastXhsRealChromeBrowser = realBrowser;
        try {
          const proc = realBrowser.process();
          _lastXhsRealChromePid = proc && proc.pid ? proc.pid : null;
        } catch (_) {
          _lastXhsRealChromePid = null;
        }
        try {
          realBrowser.disconnect();
        } catch (_) {}
      }
    }
  };

  const createWindowAndAttempt = async () => {
    if (finished) return;

    // 小红书 + 真实浏览器模式开关（fallback 时跳过，避免循环）
    if (isXhsTask && data.useRealBrowser && !_xhsRealChromeFallback) {
      return runXhsRealChrome();
    }

    currentAttempt++;
    if (currentAttempt > maxRetries) {
      console.log("已达到最大重试次数，操作失败", data);
      safeReply("puppeteer-noLogin", data);
      await replyFailureWithShot({
        ...data,
        status: false,
        message: "已达到最大重试次数，发布失败",
      });
      finishOnce();
      return;
    }

    let browser;
    let win;
    let page;
    let cleanupAttemptWindow = null;
    let scheduleRetry = null;

    try {
      const proxyResult = await applyAccountProxyForTask({
        partition: data.partition,
        phone: data.phone,
        pt: data.pt,
      });
      if (finished) return;
      if (proxyResult.applied) {
        console.log(
          `[proxy] 发布任务 ${data.partition} 使用代理 ${proxyResult.display}`
        );
      }

      // 与账号管理一致，先原生加载再接入 Puppeteer。通用脚本会干扰
      // 公众号首页和编辑器布局，也可能导致头条云端草稿保存失败（7050）。
      if (!loadBeforeConnect) {
        browser = await connectDevTools(app, puppeteer);
        if (finished) {
          browser.disconnect();
          return;
        }
        activeBrowser = browser;
      }
      const initialShow = isXhsTask
        ? true
        : data.mmCliSuppressWindow
        ? false
        : data?.show ?? false;
      win = new BrowserWindow({
        show: initialShow,
        width: data?.width ?? (isGzhArticle ? 1200 : 1300),
        height: data?.height ?? 800,
        autoHideMenuBar: isGzhArticle,
        title: `${data.partition} (尝试${currentAttempt}/${maxRetries})`,
        webPreferences: {
          partition: data.partition,
          nodeIntegration: false,
          contextIsolation: true,
          devTools: true,
        },
      });
      win._mmInitiallyShown = Boolean(initialShow);
      activeWin = win;
      openPublishWindows.add(win);
      const isStatusTask = String(data.pt || "").endsWith("状态");
      const unregisterPublishWindow = isStatusTask
        ? () => {}
        : registerPublishWindow(
            win,
            {
              recordId: data.recordId,
              recordDate: data.recordDate,
              taskId: data.taskId,
              pt: data.pt,
              partition: data.partition,
              phone: data.phone,
              bookName: data.bookName,
              textOtherName:
                data.textOtherName || (data.data && data.data.textOtherName),
              selectedFile:
                data.selectedFile ||
                (data.filePath ? path.basename(String(data.filePath)) : ""),
              title:
                data.title ||
                (data.data && (data.data.title || data.data.bt1)) ||
                "",
            },
            {
              userDataDir: getSafeUserDataDir(),
              pushDataDir: getSafePushDataDir(),
              appRef: app,
            }
          );

      let windowCleaned = false;
      let retryScheduled = false;
      cleanupAttemptWindow = () => {
        if (windowCleaned) return;
        windowCleaned = true;
        openPublishWindows.delete(win);
        unregisterPublishWindow();
        if (actionCheckTimer) {
          clearTimeout(actionCheckTimer);
          actionCheckTimer = null;
        }
        if (autoCloseTimer) {
          clearTimeout(autoCloseTimer);
          autoCloseTimer = null;
        }
        try {
          if (browser) browser.disconnect();
        } catch (_) {
          // 忽略
        }
        if (activeWin === win) {
          activeWin = null;
          activePage = null;
        }
        if (activeBrowser === browser) activeBrowser = null;
      };

      scheduleRetry = () => {
        if (finished || retryScheduled) return;
        retryScheduled = true;
        setTimeout(() => {
          createWindowAndAttempt().catch((err) => {
            console.error("重试创建窗口失败:", err);
            safeReply("puppeteerFile-done", {
              ...data,
              status: false,
              message: "重试失败",
            });
            finishOnce();
          });
        }, retryDelay);
      };

      // 尽早绑定 closed 监听，避免 loadURL / pie.getPage 抛错或提前关窗时泄漏
      // openPublishWindows、active-publish-windows.json 与 autoCloseTimer。
      win.on("closed", () => {
        cleanupAttemptWindow();
        if (finished) return;
        if (isGzhArticle && data.gzhDraftSaveAttempted) {
          safeReply("puppeteerFile-done", {
            ...data, status: true, publishMode: "draft", draftVerified: false,
            draftUnverified: true, needsAttention: true, noRetry: true,
            outcome: "draft_unverified", message: "公众号草稿保存后窗口关闭，尚未重新打开核验，请检查草稿箱。",
          });
          finishOnce();
          return;
        }
        if (isGzhArticle && data.gzhSubmitAttempted) {
          safeReply("puppeteerFile-done", {
            ...data, status: true, publishAbnormal: true, needsAttention: true, noRetry: true,
            outcome: "publish_abnormal", message: "公众号提交后窗口关闭，请先到公众号草稿箱或发表记录核对，避免重复操作。",
          });
          finishOnce();
          return;
        }
        if (isZhihuArticle && data.zhihuSubmitAttempted) {
          safeReply("puppeteerFile-done", {
            ...data, status: true, publishAbnormal: true, needsAttention: true, noRetry: true,
            outcome: "publish_abnormal", message: "提交后窗口关闭，请先到知乎创作中心核对，避免重复发布。",
          });
          finishOnce();
          return;
        }
        const retry =
          Boolean(win._mmRetryAfterClose) && currentAttempt < maxRetries;
        if (retry) {
          scheduleRetry();
          return;
        }
        // 用户主动关窗（非程序自动关窗 / 非重试关窗）：跳过该平台，继续队列中的下一项
        const userClosed = !win._mmClosedByProgram;
        if (userClosed) {
          console.log(`用户关闭 ${data.partition} 发布窗口，跳过 ${data.pt}`);
          safeReply("puppeteerFile-done", {
            ...data,
            status: false,
            skipped: true,
            message: "用户关闭窗口，已跳过该平台的发布",
          });
          finishOnce();
          return;
        }
        if (win._mmAutoClosed) {
          safeReply("puppeteerFile-done", {
            ...data,
            status: false,
            message: "发布窗口超时已自动关闭，任务结束",
          });
          finishOnce();
          return;
        }
        if (currentAttempt >= maxRetries) {
          safeReply("puppeteer-noLogin", data);
          // 窗口此刻已销毁，页面截不到图，直接回执
          safeReply("puppeteerFile-done", {
            ...data,
            status: false,
            message: "窗口已关闭，任务结束",
          });
          finishOnce();
          return;
        }
        safeReply("puppeteerFile-done", {
          ...data,
          status: false,
          message: "发布窗口已关闭，任务中止",
        });
        finishOnce();
      });

      if (win.webContents && typeof win.webContents.on === "function") {
        win.webContents.on("render-process-gone", (_ev, details) => {
          if (finished) return;
          const reason = (details && details.reason) || "unknown";
          console.error(
            `[puppeteer] ${data.partition} 渲染进程异常退出（reason=${reason}，尝试 ${currentAttempt}/${maxRetries}）`
          );
          if (currentAttempt < maxRetries) {
            if (win && !win.isDestroyed()) {
              win._mmRetryAfterClose = true;
              closePublishWinProgrammatically(win);
            } else {
              cleanupAttemptWindow();
              scheduleRetry();
            }
            return;
          }
          if (isGzhArticle && data.gzhDraftSaveAttempted) {
            safeReply("puppeteerFile-done", {
              ...data, status: true, publishMode: "draft", draftVerified: false,
              draftUnverified: true, needsAttention: true, noRetry: true,
              outcome: "draft_unverified", message: "公众号草稿保存后页面异常退出，尚未重新打开核验，请检查草稿箱。",
            });
            finishOnce();
            if (win && !win.isDestroyed()) closePublishWinProgrammatically(win);
            return;
          }
          safeReply("puppeteerFile-done", {
            ...data,
            ...(isToutiaoArticle || (isZhihuArticle && data.zhihuSubmitAttempted) ||
              (isGzhArticle && data.gzhSubmitAttempted) ? {
              status: true, publishAbnormal: true, needsAttention: true, noRetry: true,
              outcome: "publish_abnormal",
              message: `${data.pt}文章发布窗口异常关闭，请先到平台作品管理和草稿箱核对，避免重复发布。`,
            } : { status: false, message: `发布页面渲染进程异常崩溃（${reason}）` }),
          });
          finishOnce();
          if (win && !win.isDestroyed()) {
            closePublishWinProgrammatically(win);
          }
        });
      }
      // 后台任务被用户通过「查看窗口」拉到前台后，点关闭按钮时默认提示「退回后台继续」，
      // 避免用户只是看一眼进度顺手点 × 却把正在上传的任务直接中止。
      win.on("close", (event) => {
        if (
          finished ||
          win._mmClosedByProgram ||
          win._mmInitiallyShown ||
          !win._mmRevealedFromBackground ||
          win.isDestroyed()
        ) {
          return;
        }
        const choice = dialog.showMessageBoxSync(win, {
          type: "question",
          title: "后台发布窗口",
          message:
            "当前任务仍在后台发布中，要把窗口退回后台继续发布，还是中止本次发布？",
          buttons: ["退回后台继续", "中止发布", "留在前台"],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        });
        if (choice === 0) {
          event.preventDefault();
          win.hide();
          return;
        }
        if (choice === 2) {
          event.preventDefault();
          return;
        }
        // choice === 1：用户明确选择中止发布，跳过页面 beforeunload 二次弹窗直接走关窗跳过链路
        skipCloseConfirmation(win);
      });
      if (!loadBeforeConnect) {
        page = await pie.getPage(browser, win);
        if (finished || activeWin !== win) return;
        activePage = page;
      }

      // 注入反自动化检测脚本（在页面 JS 执行前生效）
      // 解决小红书等平台判定 Electron 为 "AI 自动化" 的问题
      if (page) await page.evaluateOnNewDocument(() => {
        // 1. 补全 window.chrome 对象（Electron 中缺失，正常 Chrome 有）
        if (!window.chrome) {
          window.chrome = {};
        }
        window.chrome.runtime = window.chrome.runtime || {};
        window.chrome.runtime.id =
          window.chrome.runtime.id ||
          "e" +
            Math.random().toString(36).slice(2, 11) +
            Math.random().toString(36).slice(2, 11);
        window.chrome.loadTimes =
          window.chrome.loadTimes ||
          function () {
            return {};
          };
        window.chrome.csi =
          window.chrome.csi ||
          function () {
            return {};
          };
        window.chrome.app =
          window.chrome.app ||
          function () {
            return {};
          };

        // 2. 补全 navigator.plugins（Electron 通常为空数组，正常 Chrome 有 PDF Viewer 等）
        if (!navigator.plugins || navigator.plugins.length === 0) {
          const createFakePlugin = (name, filename, desc) => {
            const plugin = {
              name,
              filename,
              description: desc,
              length: 1,
              0: { type: "application/x-google-chrome-pdf", suffixes: "pdf" },
              item() {
                return null;
              },
              namedItem() {
                return null;
              },
            };
            return plugin;
          };
          const fakePlugins = [
            createFakePlugin(
              "Chrome PDF Plugin",
              "internal-pdf-viewer",
              "Portable Document Format"
            ),
            createFakePlugin(
              "Chrome PDF Viewer",
              "mhjfbmdgcfjbbpaeojofohoefgiehjai",
              ""
            ),
            createFakePlugin("Native Client", "internal-nacl-plugin", ""),
          ];
          Object.defineProperty(navigator, "plugins", {
            get() {
              const arr = Object.create(
                fakePlugins.length === 0
                  ? Array.prototype
                  : {
                      ...Object.getPrototypeOf(fakePlugins[0]),
                      length: fakePlugins.length,
                      item(i) {
                        return fakePlugins[i] || null;
                      },
                      namedItem(name) {
                        return fakePlugins.find((p) => p.name === name) || null;
                      },
                      refresh() {},
                    }
              );
              fakePlugins.forEach((p, i) => (arr[i] = p));
              return arr;
            },
          });
          Object.defineProperty(navigator, "mimeTypes", {
            get() {
              const types = [
                {
                  type: "application/pdf",
                  suffixes: "pdf",
                  description: "Portable Document Format",
                  enabledPlugin: fakePlugins[0],
                },
                {
                  type: "text/pdf",
                  suffixes: "pdf",
                  description: "Portable Document Format",
                  enabledPlugin: fakePlugins[0],
                },
              ];
              const arr = Object.create({
                ...Object.getPrototypeOf(types[0]),
                length: types.length,
                item(i) {
                  return types[i] || null;
                },
                namedItem(name) {
                  return types.find((t) => t.type === name) || null;
                },
              });
              types.forEach((t, i) => (arr[i] = t));
              return arr;
            },
          });
        }

        // 3. 覆盖 navigator.hardwareConcurrency（Electron 可能暴露真实核心数，正常 Chrome 会模糊）
        const cp = Object.getOwnPropertyDescriptor(
          Navigator.prototype,
          "hardwareConcurrency"
        );
        if (cp && cp.configurable) {
          Object.defineProperty(navigator, "hardwareConcurrency", {
            get() {
              return 8;
            },
          });
        }

        // 4. 补全 navigator.languages 为正常中文用户设置
        const origLanguages = navigator.languages;
        if (!origLanguages || origLanguages.length === 0) {
          Object.defineProperty(navigator, "languages", {
            get() {
              return ["zh-CN", "zh", "en"];
            },
          });
        }

        // 5. 覆盖 permissions.query（Electron 返回状态与 Chrome 不一致）
        const origQuery =
          window.navigator.permissions && window.navigator.permissions.query;
        if (origQuery) {
          const origQueryFn = origQuery.bind(window.navigator.permissions);
          window.navigator.permissions.query = function (parameters) {
            if (parameters && parameters.name === "notifications") {
              return Promise.resolve({
                state: Notification.permission,
                onchange: null,
              });
            }
            return origQueryFn(parameters);
          };
        }

        // 6. 抹掉 webdriver 属性（双保险，stealth 插件也应处理了）
        Object.defineProperty(navigator, "webdriver", {
          get: () => false,
        });
      });

      // 平台自己打开的弹窗（预览/编辑/确认等）同源放行，跨域仍拒绝
      // 公众号从首页点「文章」可能打开新窗口，后续导入和回执仍需绑定同一任务。
      installSameSitePopupPolicy(win, isGzhArticle ? url =>
        isNewGzhEditor(url) && /^https:\/\/mp\.weixin\.qq\.com\/(?:cgi-bin\/home)?(?:[?#]|$)/.test(win.webContents.getURL())
        : undefined);

      // 站点在上传中常注册 beforeunload；用户主动关窗时二次确认，程序自动关窗见 skipCloseConfirmation。
      win.webContents.on("will-prevent-unload", (event) => {
        if (win._mmAllowCloseWithoutConfirm) {
          win._mmAllowCloseWithoutConfirm = false;
          event.preventDefault();
          return;
        }
        if (win.isDestroyed()) return;
        const choice = dialog.showMessageBoxSync(win, {
          type: "warning",
          title: "关闭发布窗口",
          message:
            "当前页面可能正在上传或已暂停，关闭将放弃未完成的操作。\n\n确定要关闭吗？",
          buttons: ["仍要关闭", "取消"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (choice === 0) {
          event.preventDefault();
        }
      });

      const AUTO_CLOSE_DELAY = UPLOAD_WINDOW_AUTO_CLOSE_MS;
      if (!isXhsTask) {
        autoCloseTimer = setTimeout(() => {
          console.log(
            `窗口 ${data.partition} 已自动关闭（${Math.round(
              AUTO_CLOSE_DELAY / 60000
            )} 分钟兜底超时）`
          );
          if (win && !win.isDestroyed()) {
            win._mmAutoClosed = true;
          }
          closePublishWinProgrammatically(win);
        }, AUTO_CLOSE_DELAY);
      }

      // 统一 UA：所有平台都强制设置 data.useragent。
      // 这一步很关键：账号管理里 <webview> 是用 ptConfig[pt].useragent（Chrome/138 桌面 UA）扫码登的，
      // 而 BrowserWindow 默认 UA 带 "Electron/x.x.x" 字样。如果发布时不改 UA，
      // 小红书 / 抖音 / 快手等站点的风控会把"同账号、不同 UA"判定为换设备，
      // cookie 即使共享也会被要求重新登录，表现就是用户看到的"重复登录"。
      // 之前的代码只在 pt 含"视频"时才 setUserAgent，是历史遗留，现在统一对齐。
      if (data.useragent) {
        if (
          win &&
          !win.isDestroyed() &&
          win.webContents &&
          !win.webContents.isDestroyed()
        ) {
          try {
            win.webContents.setUserAgent(data.useragent);
          } catch (e) {
            console.warn("win.webContents.setUserAgent 失败:", e?.message || e);
          }
        }
        try {
          if (page) await page.setUserAgent(data.useragent);
        } catch (e) {
          console.warn("page.setUserAgent 失败:", e?.message || e);
        }
      }

      if (data.pt.indexOf("视频") !== -1 || data.pt === "哔哩哔哩") {
        // B 站投稿页的上传控件可能早于其他资源就绪，避免等待整页 load 卡住选文件。
        await page.goto(data.url, {
          waitUntil: "domcontentloaded",
          timeout: 60000,
        });
      } else {
        await win.loadURL(data.url);
      }

      if (loadBeforeConnect) {
        if (finished || win.isDestroyed()) return;
        browser = await connectDevTools(app, puppeteerCore);
        if (finished || win.isDestroyed()) {
          browser.disconnect();
          return;
        }
        activeBrowser = browser;
        page = await pie.getPage(browser, win, false);
        if (finished || win.isDestroyed()) return;
        activePage = page;
      }

      if (finished || activeWin !== win) return;
      actionCheckTimer = setTimeout(async () => {
        actionCheckTimer = null;
        if (finished || activeWin !== win) return;
        try {
          if (!page || typeof page.url !== "function") {
            throw new Error("页面对象不可用");
          }
          const currentUrl = page.url();
          if (isExpectedPublishUrl(data, currentUrl)) {
            const handlerKey =
              data &&
              data.textType === "article" &&
              typeof Type[`${data.pt}文章`] === "function"
                ? `${data.pt}文章`
                : data.pt;
            const action = isToutiaoArticle ? publishToutiaoArticle : Type[handlerKey];
            if (typeof action !== "function") {
              // pt 没注册处理器属于配置/调用方错误，重试 5 次也变不出来 handler，
              // 反而会反复打开同一个 URL，触发站点重复登录（典型例子：账号管理
              // 之前发的 pt="小红书登录" 在 Type.js 里没对应项）。直接终结任务。
              console.warn(
                `未找到平台处理器: ${data.pt}，跳过重试直接结束任务`
              );
              await replyFailureWithShot({
                ...data,
                status: false,
                message: `未找到平台处理器: ${data.pt}`,
              });
              finishOnce();
              if (win && !win.isDestroyed())
                closePublishWinProgrammatically(win);
              return;
            }
            await action(page, data, win, createAttemptTransport(win), finishOnce);
            finishWithoutReceipt(win);
          } else {
            console.log(
              `尝试${currentAttempt} URL不匹配: ${currentUrl}，关闭窗口并重新尝试`
            );
            if (isPlatformLoginUrl(data.pt, currentUrl)) {
              const message = `${data.pt}登录状态已失效，请重新登录后再试`;
              console.error(`[auth] ${message}: ${currentUrl}`);
              safeReply("puppeteer-noLogin", {
                ...data,
                currentUrl,
                loginRequired: true,
                message,
              });
              // 必须成对补发 puppeteerFile-done：GUI 发布记录只由该事件驱动，
              // 只发 noLogin 会让记录永远停在初始的「保存草稿中 / 发布中」。
              safeReply("puppeteerFile-done", {
                ...data,
                status: false,
                currentUrl,
                loginRequired: true,
                message,
              });
              finishOnce();
              if (win && !win.isDestroyed()) {
                closePublishWinProgrammatically(win);
              }
              return;
            }
            if (isXhsTask) {
              await replyFailureWithShot({
                ...data,
                status: false,
                message: `小红书页面地址异常，已保留窗口: ${currentUrl}`,
              });
              finishOnce();
              return;
            }
            if (currentAttempt >= maxRetries) {
              await replyFailureWithShot({
                ...data,
                status: false,
                message: `${data.pt}发布页地址异常（${currentUrl}）`,
              });
              finishOnce();
              if (win && !win.isDestroyed()) {
                closePublishWinProgrammatically(win);
              }
              return;
            }
            if (win && !win.isDestroyed()) {
              win._mmRetryAfterClose = true;
              closePublishWinProgrammatically(win);
            } else {
              cleanupAttemptWindow();
              scheduleRetry();
            }
          }
        } catch (err) {
          if (finished || activeWin !== win) return;
          console.log(`尝试${currentAttempt}执行平台逻辑失败:`, err);
          const failurePayload = err && err._mmUploadFailurePayload;
          if (failurePayload && failurePayload.loginRequired === true) {
            const message =
              failurePayload.message || `${data.pt}登录状态已失效，请重新登录后再试`;
            safeReply("puppeteer-noLogin", {
              ...data,
              ...failurePayload,
              loginRequired: true,
              message,
            });
            safeReply("puppeteerFile-done", {
              ...data,
              ...failurePayload,
              status: false,
              loginRequired: true,
              message,
            });
            finishOnce();
            if (win && !win.isDestroyed()) {
              closePublishWinProgrammatically(win);
            }
            return;
          }
          if (
            (failurePayload && failurePayload.noRetry === true) ||
            currentAttempt >= maxRetries
          ) {
            const publicFailurePayload = { ...(failurePayload || {}) };
            if (isBjhArticle) delete publicFailurePayload.noRetry;
            await replyFailureWithShot({
              ...data,
              ...publicFailurePayload,
              status: false,
              message: (failurePayload && failurePayload.message) || "执行失败",
            });
            // 先结束任务，再关窗，避免 closed 再补发一次失败回执并重复计数。
            finishOnce();
            if (!isXhsTask && win && !win.isDestroyed())
              closePublishWinProgrammatically(win);
            return;
          }
          if (win && !win.isDestroyed()) {
            win._mmRetryAfterClose = true;
            closePublishWinProgrammatically(win);
          } else {
            cleanupAttemptWindow();
            scheduleRetry();
          }
        }
      }, 3000);
    } catch (error) {
      if (finished || (win && activeWin !== win)) return;
      const proxyConfigError =
        error && /代理/.test(String(error.message || error));
      if (proxyConfigError) {
        console.log(`尝试${currentAttempt}代理配置错误:`, error);
        await replyFailureWithShot({
          ...data,
          status: false,
          message: error.message || "代理配置错误",
        });
        finishOnce();
        return;
      }
      console.log(`尝试${currentAttempt}发生错误:`, error);
      if (isXhsTask) {
        await replyFailureWithShot({
          ...data,
          status: false,
          message: error.message || "小红书任务异常，已保留窗口",
        });
        finishOnce();
        return;
      }
      if (currentAttempt >= maxRetries) {
        await replyFailureWithShot({
          ...data,
          status: false,
          message: (error && error.message) || "发布窗口异常",
        });
        finishOnce();
        if (win && !win.isDestroyed()) {
          closePublishWinProgrammatically(win);
        }
        return;
      }
      if (win && !win.isDestroyed()) {
        // win.on("closed") 已提前挂载，关窗后会经由 scheduleRetry 触发下一轮，
        // 这里不再重复 setTimeout，避免单次异常演变成双重重试。
        win._mmRetryAfterClose = true;
        closePublishWinProgrammatically(win);
      } else {
        if (typeof cleanupAttemptWindow === "function") cleanupAttemptWindow();
        else if (browser) {
          try {
            browser.disconnect();
          } catch (_) {}
        }
        if (finished) return;
        if (typeof scheduleRetry === "function") {
          scheduleRetry();
        } else {
          setTimeout(() => {
            createWindowAndAttempt().catch((err) => {
              console.error("重试创建窗口失败:", err);
              safeReply("puppeteerFile-done", {
                ...data,
                status: false,
                message: "重试失败",
              });
              finishOnce();
            });
          }, retryDelay);
        }
      }
    }
  };

  if (runtimeTask && typeof runtimeTask.setCancelHandler === "function") {
    runtimeTask.setCancelHandler((reason) => {
      if (finished) return;
      const message = reason || "上传任务已主动中断";
      if (isGzhArticle && data.gzhSubmitAttempted) {
        safeReply("puppeteerFile-done", {
          ...data, status: true, publishAbnormal: true, needsAttention: true, noRetry: true,
          outcome: "publish_abnormal", message: "公众号提交后任务中断，请到公众号草稿箱或发表记录核对，避免重复操作。",
        });
        const publishingWindow = activeWin;
        finishOnce();
        closePublishWinProgrammatically(publishingWindow);
        return;
      }
      if (isGzhArticle && data.gzhDraftSaveAttempted) {
        safeReply("puppeteerFile-done", {
          ...data, status: true, publishMode: "draft", draftVerified: false,
          draftUnverified: true, needsAttention: true, noRetry: true,
          outcome: "draft_unverified", message: "公众号草稿保存后任务中断，尚未重新打开核验，请检查草稿箱。",
        });
        const publishingWindow = activeWin;
        finishOnce();
        closePublishWinProgrammatically(publishingWindow);
        return;
      }
      if (isZhihuArticle && data.zhihuSubmitAttempted) {
        safeReply("puppeteerFile-done", {
          ...data, status: true, publishAbnormal: true, needsAttention: true, noRetry: true,
          outcome: "publish_abnormal", message: "提交后任务中断，请到知乎创作中心核对，避免重复发布。",
        });
        const publishingWindow = activeWin;
        finishOnce();
        closePublishWinProgrammatically(publishingWindow);
        return;
      }
      safeReply("puppeteerFile-done", {
        ...data,
        status: false,
        interrupted: true,
        message,
      });
      finishOnce();
      if (activeWin && !activeWin.isDestroyed()) {
        closePublishWinProgrammatically(activeWin);
      }
    });
  }

  setTimeout(() => {
    createWindowAndAttempt().catch((err) => {
      console.error("首次创建窗口失败:", err);
      safeReply("puppeteerFile-done", {
        ...data,
        status: false,
        message: "创建窗口失败",
      });
      finishOnce();
    });
  }, retryDelay);
}

/** @deprecated 使用 registerPuppeteerIpc */
export default function upFile() {
  registerPuppeteerIpc();
}

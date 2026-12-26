"use strict";

// 必须在首次 console.* 之前安装，防止输出管道被外部关闭时异步 EPIPE 崩溃主进程
import { installStdioEpipeGuard } from "./services/stdioEpipeGuard";
installStdioEpipeGuard();

const electron = require("electron");
if (typeof electron !== "object" || !electron.app) {
  const runAsNode = process.env.ELECTRON_RUN_AS_NODE;
  if (runAsNode && String(runAsNode).trim() !== "") {
    console.error(
      "MatrixMedia: 检测到环境变量 ELECTRON_RUN_AS_NODE 已开启，主进程会得到 npm 的 electron 路径字符串而非 API。",
      "请先取消该变量后再启动，例如：ELECTRON_RUN_AS_NODE= electron . cli publish --help"
    );
  } else {
    console.error(
      "MatrixMedia: require('electron') 异常，请使用「electron .」从项目根启动（勿直接 electron path/to/main.js）。",
      typeof electron
    );
  }
  process.exit(1);
}
const app = electron.app;
const { Tray, nativeImage, Menu, dialog, screen, shell } = electron;

import Server from "./server/index";
import initWindow from "./services/windowManager";
import DisableButton from "./config/DisableButton";
import fs from "fs";
import path from "path";
import pie from "puppeteer-in-electron";
import { isCliMode, runCliMain } from "./cli";
import { startScheduledPublishScheduler } from "./services/scheduledPublish";
import { registerWorkLinks } from "./services/publishedWorkLinks";
import { startLoginHealthCheck } from "./services/loginHealthCheck";
import {
  installMainProcessLogFile,
  getMainProcessLogDir,
  getMainProcessLogFilePath,
  clearMainProcessLogFile,
} from "./services/mainProcessLogFile";
import {
  hasActivePublishTasks,
  cancelPuppeteerTasks,
} from "./services/puppeteerFile";
import { cleanupCurrentProcessRegistry } from "./services/publishWindowRegistry";
import {
  setCliShutdownExitHandler,
  triggerCliPublishShutdown,
} from "./services/cliShutdownGuard";
import { destroyAccountLoginWindows } from "./services/accountLoginWindowManager";
import { closeAllSocksBridges } from "./services/socksBridge";
import { ensureAccountRecordsMigrated } from "./services/accountMigration";
import { initializeElectronRuntime } from "./services/electronStartup";
import { reportUsageTelemetry } from "./services/usageTelemetry";
import { checkForUpdate, downloadLatestUpdate } from "./services/updateChecker";

const cliMode = isCliMode(process.argv);

// 确保 dev / cli / 打包后 userData 路径一致（都用 matrix-video）
// 否则 persist: partition 的 cookie 会存在不同目录，登录状态不共享
if (app.name !== "matrix-video") {
  app.name = "matrix-video";
}
installMainProcessLogFile(app);

if (process.platform === "win32") {
  app.setAppUserModelId("com.matrix.video");
}

const canStart = cliMode || app.requestSingleInstanceLock();
if (!canStart) app.quit();

app.commandLine.appendSwitch("disable-features", "OutOfBlinkCors");

app.on("window-all-closed", () => {
  // Electron 未监听 window-all-closed 时默认自动 app.quit()（退出码 0），
  // 会导致 CLI 模式下的关窗重试（attempt 1 -> attempt 2）或失败回写/收尾被提前中止。
  // CLI 模式的退出码与生命周期统一由 runCliMain -> app.exit(exitCode) 控制。
  if (!cliMode) {
    app.quit();
  }
});

let tray;
let mainWin = null;
let allowQuit = false;

// 主窗口关闭时只是隐藏（托盘常驻），macOS 点 Dock 图标触发 activate、
// 再次启动触发 second-instance，都要把隐藏的主窗口重新显示出来，
// 否则会出现「Dock 只剩图标、点了没界面」。
function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (mainWin.isMinimized()) mainWin.restore();
  if (!mainWin.isVisible()) mainWin.show();
  mainWin.focus();
}

if (!cliMode) {
  app.on("activate", showMainWindow);
  app.on("second-instance", showMainWindow);
}

function notifyQuitWarning() {
  const win = mainWin && !mainWin.isDestroyed() ? mainWin : null;
  if (win && win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send("app-quit-toast");
  }
}

function performQuit() {
  if (hasActivePublishTasks()) {
    cancelPuppeteerTasks("应用退出，已中断发布");
  }
  try {
    cleanupCurrentProcessRegistry(app.getPath("userData"));
  } catch (_) {}
  destroyAccountLoginWindows();
  allowQuit = true;
  app.quit();
}

function requestQuit() {
  if (allowQuit || !hasActivePublishTasks()) {
    // 没有正在发布的任务时直接退出，不弹「退出会停止正在发布的视频」确认框
    performQuit();
    return;
  }
  notifyQuitWarning();
  const parent = mainWin && !mainWin.isDestroyed() ? mainWin : undefined;
  const choice = dialog.showMessageBoxSync(parent, {
    type: "warning",
    title: "退出程序",
    message: "退出会停止正在发布的视频，确定要退出吗？",
    buttons: ["退出", "取消"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (choice === 0) performQuit();
}

// 托盘「检查更新」：主动到 Gitee 检查最新 Release，
// 有新版本时弹窗确认并立即开始下载安装包（下载进度仍由主窗口页面展示）。
async function checkUpdateFromTray(win) {
  try {
    const result = await checkForUpdate();
    if (!result || !result.latestVersion) {
      dialog.showMessageBox(win, {
        type: "info",
        title: "检查更新",
        message: "未能获取到版本信息，请检查网络后重试。",
        buttons: ["确定"],
        noLink: true,
      });
      return;
    }
    if (!result.hasUpdate) {
      dialog.showMessageBox(win, {
        type: "info",
        title: "检查更新",
        message: `当前已是最新版本（v${result.currentVersion}）。`,
        buttons: ["确定"],
        noLink: true,
      });
      return;
    }
    // 检查到新版本：主动询问并下载最新安装包
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      title: "发现新版本",
      message: `发现新版本 ${result.latestVersion}（当前 v${result.currentVersion}）`,
      detail: "是否立即下载最新安装包？下载完成后可在系统下载目录中找到安装包。",
      buttons: ["立即下载", "取消"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    const dl = await downloadLatestUpdate(win);
    if (!dl.ok) {
      dialog.showErrorBox("下载失败", dl.message || "启动下载失败");
      return;
    }
    // 下载已开始，主窗口收起时给个提示，避免用户以为没反应
    if (!win.isVisible()) {
      win.show();
    }
    dialog.showMessageBox(win, {
      type: "info",
      title: "正在下载更新",
      message: `已开始下载 ${result.latestVersion} 安装包。`,
      detail: "可在主界面的下载进度中查看，完成后运行安装包即可完成更新。",
      buttons: ["确定"],
      noLink: true,
    });
  } catch (e) {
    console.error("[tray] 检查更新失败:", e && (e.stack || e.message));
    dialog.showErrorBox("检查更新失败", (e && e.message) || String(e));
  }
}

if (!cliMode) {
  app.on("before-quit", (event) => {
    if (allowQuit) return;
    if (!hasActivePublishTasks()) {
      allowQuit = true;
      return;
    }
    // ponytail: 本地开发热重启会被 kill，跳过退出二次确认，避免卡死
    if (process.env.NODE_ENV === "development") {
      allowQuit = true;
      return;
    }
    event.preventDefault();
    setImmediate(() => {
      requestQuit();
    });
  });
} else {
  setCliShutdownExitHandler((code) => app.exit(code));
  const cleanupCliOnQuit = () => {
    triggerCliPublishShutdown("CLI 应用退出，发布已中断");
    try {
      cleanupCurrentProcessRegistry(app.getPath("userData"));
    } catch (_) {}
    try {
      closeAllSocksBridges();
    } catch (_) {}
  };
  app.on("before-quit", cleanupCliOnQuit);
  app.on("will-quit", cleanupCliOnQuit);
}

// Electron 24 的 net 模块（SimpleURLLoader）遇到代理隧道类网络错误时，即使
// 请求上挂了 error 监听，仍会把错误以 uncaughtException 形式抛出（如
// net::ERR_TUNNEL_CONNECTION_FAILED），默认行为是弹「主进程错误」对话框。
// 这里兜底记录日志、不弹框不退出；真正的请求失败仍由各调用方的
// error/reject 路径处理。注意：handler 内不能再 throw（会递归触发本事件）。
process.on("uncaughtException", (err) => {
  const message = err && err.message ? String(err.message) : String(err);
  if (/^net::ERR_/.test(message)) {
    console.error("[main] net 网络错误已兜底（不弹框不退出）:", message);
    return;
  }
  console.error("[main] uncaughtException（已记录，不弹框不退出）:", err && (err.stack || message));
});

async function startApplication() {
  try {
    await initializeElectronRuntime({ app, pie });
    // 账号记录「分组新模型」一次性迁移（幂等，失败自动回退历史规则）
    ensureAccountRecordsMigrated();
    // 仅恢复未完成的统计事务，普通启动不迁移旧快照。
    try {
      require("./services/dataStats/store.js").recoverPendingMigration();
    } catch (error) {
      console.error("[dataStats] 历史统计恢复失败，暂停统计写入", error.message);
    }
    // 匿名使用统计（best-effort，不阻塞启动）
    reportUsageTelemetry(app, cliMode ? "cli" : "gui").catch(() => {});
    if (cliMode) {
      console.log("[startup] CLI 参数已识别，开始执行命令");
      const code = await runCliMain(process.argv);
      const exitCode = typeof code === "number" ? code : 0;
      console.log(`[startup] CLI 执行结束，退出码=${exitCode}`);
      app.exit(exitCode);
      return;
    }
    // 在渲染进程读取账号前确保内置服务已就绪。
    await Server.StatrServer();
    onAppReady();
  } catch (err) {
    const message = err && err.stack ? err.stack : String(err);
    console.error("[startup] Electron/Puppeteer 启动失败:", message);
    app.exit(1);
  }
}

if (canStart) startApplication();

function onAppReady() {
  registerWorkLinks({ ipcMain: electron.ipcMain, shell, mainWindow: () => mainWin });
  startScheduledPublishScheduler();
  // 登录态定时巡检（仅 GUI；CLI 模式在 startApplication 提前 return，不会走到这里）
  startLoginHealthCheck({
    focusMainWindow: () => {
      if (mainWin && !mainWin.isDestroyed()) {
        if (!mainWin.isVisible()) mainWin.show();
        mainWin.focus();
      }
    },
  });
  initWindow((win) => {
    mainWin = win;

    // 拦截窗口关闭：未确认退出时隐藏窗口而非销毁，避免 "Object has been destroyed"
    win.on("close", (event) => {
      if (!allowQuit) {
        event.preventDefault();
        win.hide();
      }
    });

    const iconPath = path.join(__static, "logo.png");
    console.log(iconPath);
    let icon = nativeImage.createFromPath(iconPath);
    if (process.platform === "darwin" && !icon.isEmpty()) {
      const scale = screen.getPrimaryDisplay().scaleFactor || 1;
      const target = Math.round(10 * scale);
      const { width, height } = icon.getSize();
      if (width > target || height > target) {
        icon = icon.resize({ width: target, height: target });
      }
    }
    tray = new Tray(icon);
    const contextMenu = Menu.buildFromTemplate([
      {
        label: "显示主界面",
        click: () => {
          showMainWindow();
        },
      },
      {
        label: "设置",
        click: function () {
          console.log("setting");
          win.webContents.send("goSetting");
        },
      },
      {
        label: "检查更新",
        click: () => {
          win.show();
          checkUpdateFromTray(win);
        },
      },
      {
        label: "重启应用",
        click: function () {
          dialog
            .showMessageBox(win, {
              type: "question",
              title: "重启应用",
              message: "是否重启应用？",
              buttons: ["是", "否"],
            })
            .then((result) => {
              if (result.response === 0) {
                win.reload();
              }
            });
        },
      },
      {
        label: "打开日志目录",
        click: () => {
          const logDir = getMainProcessLogDir(app);
          shell.openPath(logDir).then((errMsg) => {
            if (errMsg) {
              dialog.showErrorBox("无法打开日志目录", errMsg);
            }
          });
        },
      },
      {
        label: "导出今日日志",
        click: async () => {
          const logPath = getMainProcessLogFilePath(app);
          const result = await dialog.showSaveDialog(win, {
            title: "导出今日日志",
            defaultPath: path.basename(logPath),
            filters: [
              { name: "日志文件", extensions: ["log"] },
              { name: "所有文件", extensions: ["*"] },
            ],
          });
          if (result.canceled || !result.filePath) return;
          try {
            fs.mkdirSync(path.dirname(logPath), { recursive: true });
            fs.closeSync(fs.openSync(logPath, "a"));
            fs.copyFileSync(logPath, result.filePath);
            await dialog.showMessageBox(win, {
              type: "info",
              title: "导出今日日志",
              message: "今日日志已导出。",
              buttons: ["确定"],
            });
          } catch (e) {
            dialog.showErrorBox(
              "导出失败",
              e && e.message ? e.message : String(e)
            );
          }
        },
      },
      {
        label: "清除日志",
        click: async () => {
          const first = await dialog.showMessageBox(win, {
            type: "warning",
            title: "清除日志",
            message:
              "将清除日志目录下所有按天保存的日志，且不可恢复。是否继续？",
            buttons: ["继续", "取消"],
            defaultId: 1,
            cancelId: 1,
          });
          if (first.response !== 0) return;
          const second = await dialog.showMessageBox(win, {
            type: "warning",
            title: "再次确认",
            message: "请再次确认：确定要清除所有日志吗？",
            buttons: ["清除", "取消"],
            defaultId: 1,
            cancelId: 1,
          });
          if (second.response !== 0) return;
          try {
            clearMainProcessLogFile(app);
            await dialog.showMessageBox(win, {
              type: "info",
              title: "清除日志",
              message: "日志已清除。",
              buttons: ["确定"],
            });
          } catch (e) {
            dialog.showErrorBox(
              "清除失败",
              e && e.message ? e.message : String(e)
            );
          }
        },
      },
      {
        label: "退出程序",
        click: () => {
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.setToolTip("矩媒");
    tray.on("click", () => {
      win.isVisible() ? win.hide() : win.show();
    });
    app.on("will-quit", () => {
      destroyAccountLoginWindows();
      closeAllSocksBridges();
      tray.destroy();
    });
  });
  DisableButton.Disablef12();
  if (process.env.NODE_ENV === "development") {
    try {
      const {
        default: installExtension,
        VUEJS_DEVTOOLS,
      } = require("electron-devtools-installer");
      installExtension(VUEJS_DEVTOOLS)
        .then((name) => console.log(`installed: ${name}`))
        .catch((err) =>
          console.log("Unable to install `vue-devtools`: \n", err)
        );
    } catch (err) {
      console.log("electron-devtools-installer 加载失败:", err);
    }
  }
}

app.on("browser-window-created", () => {
  if (!cliMode) {
    console.log("window-created");
  }
});

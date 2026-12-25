import { ipcRenderer } from "electron";
import { Message } from "element-ui";
import ptConfig from "@/utils/configUrl";
import { buildAccountPartition } from "../../shared/accountPartition.js";
import { accountDisplayLabel, buildAccountPartitionOf } from "../../shared/accountIdentity.js";
import { isXhsPlatform } from "../../shared/xhsPublishPolicy.js";

const openingBackends = new Set();

// 侧栏双击和页面按钮共用入口。按点击的账号定位，避免路由过渡期间打开上一个账号。
export async function openAccountBackend(account, { login = false } = {}) {
  const { pt, useRealBrowser } = account;
  const url = login ? ptConfig[pt]?.index : ptConfig[pt]?.dashboard;
  if (!url) return Message.error("未找到平台配置：" + pt);
  const partition = buildAccountPartitionOf(account, pt);
  if (openingBackends.has(partition)) return;
  openingBackends.add(partition);
  try {
    const chrome = isXhsPlatform(pt) && useRealBrowser;
    const result = chrome
      ? await ipcRenderer.invoke("open-xhs-real-chrome-login", { url, partition, phone: account.phone, recheck: login })
      : await openLoginWindow({ ...account, partition, url, recheck: login });
    if (!result || result.ok === false) {
      Message.error(result?.message || "打开账号后台失败");
    } else if (result.reused) {
      Message.info("已切换到账号后台");
    } else if (chrome) {
      Message.success("已在 Chrome 中打开小红书账号后台");
    }
  } catch (e) {
    Message.error("打开账号后台失败：" + (e?.message || e));
  } finally {
    openingBackends.delete(partition);
  }
}

/**
 * 统一的「打开独立 BrowserWindow 进行账号登录」入口。
 *
 * 历史背景：原来项目里用 <webview> + el-dialog 弹登录，小红书等站点会通过
 * GuestView 指纹 (websectiga / sec_poison_id / window.parent / 等)
 * 把会话标红，导致登陆后点草稿箱、点发布反复跳登录。
 *
 * 现在所有登录入口都走主进程的 `open-account-login-window` IPC，
 * 弹一个普通 BrowserWindow（partition / UA 跟 puppeteer 发布窗一致），
 * 反爬识别不到 webview 特征，登录态可以直接复用到发布流程。
 *
 * @param {Object} item    至少包含 pt + (partition 或 phone)；可选 url。
 *                         partition 须为完整值（buildAccountPartition 规则拼好），原样使用不再加工
 * @returns {Promise<{ok:boolean,reused?:boolean,message?:string}>}
 */
export default async function openLoginWindow(item) {
  if (!item) return { ok: false, message: "缺少 item" };
  const rawPt = item.pt || "";
  // 状态轮询里 pt 形如 "小红书状态"，配置表里只有 "小红书"，统一去掉后缀
  const pt = String(rawPt).replace("状态", "").replace("登录", "");
  const cfg = ptConfig[pt];
  if (!cfg) return { ok: false, message: "未找到平台配置: " + pt };

  // 传入的 partition 视为完整值直接使用；历史上对它再 split("-")[0] 会把
  // 带 "-" 账号名的完整 partition 截断（连平台后缀一起丢掉），拼出错误分区
  const partition =
    (item.partition && String(item.partition)) ||
    buildAccountPartition(item.phone, pt);

  const url = item.url || cfg.index;
  const useragent = cfg.useragent;

  return ipcRenderer.invoke("open-account-login-window", {
    partition,
    url,
    useragent,
    // 窗口标题用「平台-账号名」，同分组多个同平台账号时便于区分
    title: accountDisplayLabel({ ...item, pt }, pt),
    phone: item.phone,
    ...(item.recheck ? { recheck: true } : {}),
    pt,
  });
}

import { BrowserWindow, net, session } from "electron";
import ptConfig from "../config/ptConfig";

// 在后台页面中执行，只返回登录结论。不要把页面正文、账号信息或完整 URL 传回应用。
export function readCreatorLogin(pt, target) {
  const url = new URL(location.href);
  const home = new URL(target);
  if (url.protocol !== "https:" || !document.body || document.readyState === "loading") return null;
  const sameOrigin = url.origin === home.origin;
  const path = url.pathname + url.hash.split("?")[0];
  const text = document.body.innerText || "";
  if (pt === "抖音" && /页面暂时无法打开/.test(text)) return null;
  if (!text.trim() || /安全验证|安全校验|完成验证|访问频繁|访问受限|滑块验证|网络异常|网络错误/.test(text) ||
      /\/(captcha|challenge|verify|security-check)(\/|$)/i.test(path)) return null;

  // 仅识别对应平台的登录跳转，不匹配 returnUrl 等查询参数。
  const loginHosts = {
    抖音: "sso.douyin.com", 哔哩哔哩: "passport.bilibili.com",
    百家号: "passport.baidu.com", 快手: "passport.kuaishou.com",
    头条: "sso.toutiao.com", 小红书: "www.xiaohongshu.com",
  };
  if (!sameOrigin && url.hostname !== loginHosts[pt]) return null;
  if (/\/(?:login|loginpage|bizlogin|signin|sign-in|passport)(?:[/.#]|$)/i.test(path)) return false;
  const loginPrompt = /^\s*(?:扫码登录|账号登录|帐号登录|密码登录|验证码登录|手机号登录|短信登录|微信登录|请先登录|登录已失效|请重新登录)\s*$/m;
  if (loginPrompt.test(text) ||
      /请使用.{0,12}扫[描码].{0,10}登录|登录已过期，请重新登录/.test(text)) return false;
  if (!sameOrigin) return null;

  // 管理页 URL 本身不足以证明已登录，必须有后台功能和账号数据等多项信号。
  const dashboard = {
    小红书: [/发布笔记|笔记管理|发布视频|成长路径|创作任务/, /粉丝|净涨粉|获赞与收藏|笔记数据|小红书号\s*[:：]\s*[\w-]+/],
    抖音: [/作品管理|发布作品|内容管理|发布视频/, /粉丝|作品数据|数据中心|创作收益/],
    快手: [/作品管理|内容管理|发布作品|发布视频|视频管理/, /粉丝|数据中心|作品分析|播放量/],
    哔哩哔哩: [/稿件管理|内容管理|视频投稿|投稿管理|发布第一支稿件|发布视频|最新稿件/, /粉丝|数据中心|播放量|创作激励|创作经营概览/],
    百家号: [/内容管理|发布作品|发布内容|创作中心/, /粉丝|收益|阅读量|数据分析/],
    头条: [/作品管理|内容管理|发布作品|创作权益/, /粉丝|收益|阅读量|数据助手/],
    公众号: [/发表记录|草稿箱|内容与互动/, /关注人数|用户管理|总用户|用户分析|新增关注/],
    知乎: [/内容管理|文章管理|我的创作/, /创作中心|数据分析|创作等级|草稿箱/],
    掘金: [/内容管理|文章管理|写文章/, /创作者中心|数据中心|草稿箱|文章数据/],
    番茄视频: [/视频管理|发布视频|作品管理|内容管理/, /播放量|粉丝|收益|数据中心/],
  };
  const expectedPath = pt === "公众号" ? "/cgi-bin/home" : home.pathname;
  if (url.pathname.replace(/\/$/, "") !== expectedPath.replace(/\/$/, "")) return null;
  // B 站新版首页会显示个人天数（老号为「成为 UP 主的第 N 天」，新号/首稿期为「在 bilibili 星球的第 N 天」），侧栏和数据卡片可能折叠或尚未渲染。
  if (pt === "哔哩哔哩" && /(?:成为\s*UP\s*主|在\s*bilibili\s*星球)\s*的第\s*\d+\s*天/i.test(text)) return true;
  const rules = dashboard[pt];
  return rules && rules.every(rule => rule.test(text)) ? true : null;
}

// 使用与统计模块相同的创作中心只读接口。只判断账号面板是否可读，不保存统计数据。
function probeBilibili(partition, config, timeoutMs) {
  return new Promise(resolve => {
    const request = net.request({
      url: new URL("/x/web/data/index/stat", config.index).href,
      session: session.fromPartition(partition),
      useSessionCookies: true,
      redirect: "error",
      headers: {
        Accept: "application/json", Referer: config.index,
        "User-Agent": config.useragent, "Cache-Control": "no-cache",
      },
    });
    const timer = setTimeout(() => {
      resolve(null);
      request.abort();
    }, timeoutMs);
    const done = result => {
      clearTimeout(timer);
      resolve(result);
    };
    request.on("error", () => done(null));
    request.on("response", response => {
      let body = "";
      response.on("error", () => done(null));
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => {
        if (response.statusCode !== 200) return done(null);
        try {
          const { code, data } = JSON.parse(body);
          if (code === -101) return done(false);
          if (code === 0 && (data?.total_fans != null || data?.total_click != null)) return done(true);
        } catch (_) {
          // 非 JSON 或接口变化时，继续通过新加载的创作中心判断。
        }
        done(null);
      });
    });
    request.end();
  });
}

// 新加载只读后台，避免使用用户窗口里残留的旧页面，亦不刷新或关闭用户窗口。
export async function probeCreatorLogin(pt, partition, timeoutMs = 15000) {
  const config = ptConfig[pt];
  if (pt === "哔哩哔哩") {
    const deadline = Date.now() + timeoutMs;
    const result = await probeBilibili(partition, config, Math.min(4000, timeoutMs)).catch(() => null);
    if (result !== null) return result;
    timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) return null;
  }
  // 验证依赖这些页面的专用登录信号，独立于用户手动打开的创作中心首页。
  const target = ["知乎", "掘金", "番茄视频", "快手"].includes(pt) ? config.listIndex : config.index;
  const win = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: {
      partition, nodeIntegration: false, contextIsolation: true, sandbox: true,
      backgroundThrottling: false,
    },
  });
  const contents = win.webContents;
  let timer;
  const check = async () => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    if (config.useragent) contents.setUserAgent(config.useragent);
    const script = "(" + readCreatorLogin.toString() + ")(" +
      JSON.stringify(pt) + "," + JSON.stringify(target) + ")";
    try {
      await win.loadURL(target);
    } catch (err) {
      // 前台脚本在首屏加载结束前重定向会中止原导航，继续检查重定向后的页面。
      if (err.code !== "ERR_ABORTED") return null;
    }
    // 前端可能在首屏出现后才完成登录跳转，等两次稳定结论。
    let previous = null;
    while (!win.isDestroyed()) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (win.isDestroyed()) break;
      let current = null;
      if (!contents.isLoadingMainFrame()) {
        try {
          current = await contents.executeJavaScript(script);
        } catch (_) {
          // 导航时旧页面的执行上下文可能已销毁，下一轮重读。
        }
      }
      if (typeof current === "boolean" && current === previous) return current;
      previous = current;
    }
    return null;
  };
  try {
    return await Promise.race([
      check(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}

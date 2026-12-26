"use strict";

// 只能接管从首页打开的新建文章页。带已有草稿编号的链接不能作为新建入口。
export function isNewGzhEditor(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.origin === "https://mp.weixin.qq.com" && url.pathname === "/cgi-bin/appmsg" &&
      url.searchParams.get("action") === "edit" && !url.searchParams.get("appmsgid");
  } catch (_) { return false; }
}

export function isPlatformLoginUrl(platform, currentUrl) {
  const pt = String(platform || "");
  const rawUrl = String(currentUrl || "");
  const loginHosts = {
    小红书: ["creator.xiaohongshu.com", "www.xiaohongshu.com"],
    掘金: ["juejin.cn"],
    快手: ["cp.kuaishou.com", "passport.kuaishou.com"],
    哔哩哔哩: ["member.bilibili.com", "passport.bilibili.com"],
    头条: ["mp.toutiao.com", "sso.toutiao.com"],
    百家号: ["baijiahao.baidu.com", "passport.baidu.com"],
    番茄视频: ["pugc.yueduwuxian.com"],
  };
  if (Array.isArray(loginHosts[pt])) {
    try {
      const url = new URL(rawUrl);
      return url.protocol === "https:" && loginHosts[pt].includes(url.hostname) &&
        /\/(?:login|loginpage|signin|sign-in)(?:[/.]|$)/i.test(url.pathname);
    } catch (_) { return false; }
  }
  if (pt === "公众号") {
    try {
      const url = new URL(rawUrl);
      return url.origin === "https://mp.weixin.qq.com" &&
        /^\/cgi-bin\/(?:login|loginpage|bizlogin)(?:\/|$)/.test(url.pathname);
    } catch (_) { return false; }
  }
  if (pt === "知乎") {
    try {
      const url = new URL(rawUrl);
      return ["www.zhihu.com", "zhihu.com", "zhuanlan.zhihu.com"].includes(url.hostname) &&
        /^\/(signin|login)(\/|$)/.test(url.pathname);
    } catch (_) { return false; }
  }
  if (pt === "视频号") {
    try {
      const url = new URL(rawUrl);
      return (
        url.origin === "https://channels.weixin.qq.com" &&
        (url.pathname === "/login.html" || url.pathname.startsWith("/login/"))
      );
    } catch (_) {
      return rawUrl.startsWith("https://channels.weixin.qq.com/login");
    }
  }
  if (pt === "抖音") {
    try {
      const url = new URL(rawUrl);
      if (url.hostname === "passport.douyin.com") return true;
      if (url.hostname === "creator.douyin.com") {
        return (
          url.pathname === "/" ||
          url.pathname === "" ||
          url.pathname === "/login" ||
          url.pathname.startsWith("/login/") ||
          url.pathname.startsWith("/creator-micro/login")
        );
      }
      if (url.hostname.endsWith(".douyin.com")) {
        return /^\/(login|passport)(\/|$)/i.test(url.pathname);
      }
      return false;
    } catch (_) {
      return (
        rawUrl.startsWith("https://passport.douyin.com") ||
        rawUrl.startsWith("https://creator.douyin.com/login")
      );
    }
  }
  return false;
}

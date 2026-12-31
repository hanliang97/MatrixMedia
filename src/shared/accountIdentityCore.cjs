"use strict";

/** CommonJS core shared by ESM accountIdentity.js and the main-process registry. */
const PLATFORM_ALIASES = {
  dy: "抖音", douyin: "抖音", 抖音: "抖音",
  sph: "视频号", 视频号: "视频号",
  blbl: "哔哩哔哩", bilibili: "哔哩哔哩", 哔哩哔哩: "哔哩哔哩",
  bjh: "百家号", 百家号: "百家号",
  tt: "头条", toutiao: "头条", 头条: "头条",
  ks: "快手", kuaishou: "快手", 快手: "快手",
  xhs: "小红书", xiaohongshu: "小红书", 小红书: "小红书",
  fqsp: "番茄视频", fanqie: "番茄视频", fq: "番茄视频", 番茄视频: "番茄视频",
  juejin: "掘金", jj: "掘金", 掘金: "掘金",
  zhihu: "知乎", 知乎: "知乎",
  gzh: "公众号", wechatmp: "公众号", 微信公众号: "公众号", 公众号: "公众号",
};
function normalizePlatform(value) {
  const raw = String(value || "").trim();
  return raw ? PLATFORM_ALIASES[raw] || PLATFORM_ALIASES[raw.toLowerCase()] || raw : "";
}
function sanitizeAccountKey(name) {
  return String(name || "").replace(/[\s\-－—–]+/g, "").trim();
}
module.exports = { normalizePlatform, sanitizeAccountKey };

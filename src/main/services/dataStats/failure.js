"use strict";

// 平台异常可能包含完整 URL、请求参数或页面内容。只存储和展示预定义的诊断。
const checkNetwork = "请检查网络连接，确认能打开平台后台后重新同步。";
const checkDashboard = "请在「媒体平台管理」打开该账号，确认后台数据能正常显示后重新同步。";
const reasons = {
  NOT_LOGGED_IN: ["登录状态检测", "平台登录已失效", "请在「媒体平台管理」重新登录该账号，再同步数据。"],
  VERIFICATION: ["平台安全验证", "平台要求完成安全验证", "请在「媒体平台管理」打开该账号，完成平台验证后重新同步。"],
  PAGE_TIMEOUT: ["打开平台后台", "等待 30 秒后，后台页面仍未加载完成", checkNetwork],
  PAGE_LOAD: ["打开平台后台", "无法加载平台后台页面", checkNetwork],
  PAGE_INIT: ["初始化平台页面", "平台页面未加载采集所需的数据或组件", checkDashboard],
  PAGE_GONE: ["平台页面运行", "采集页面已意外关闭", "请重新同步。若反复出现，请重启应用后再试。"],
  NETWORK: ["请求统计数据", "无法连接到平台的数据服务", checkNetwork],
  ACCOUNT_DATA: ["获取账号数据", "未能读取平台统计看板", checkDashboard],
  WORK_LIST: ["获取作品列表", "未能读取平台作品列表", "请确认平台后台能打开作品列表，再重新同步。"],
  COLLECT_TIMEOUT: ["采集统计数据", "等待平台返回统计数据超时", checkNetwork],
  NO_DATA: ["采集统计数据", "平台未返回有效的统计数据", checkDashboard],
  INVALID_DATA: ["解析统计数据", "平台返回的数据格式无法识别", "请稍后重试。若持续失败，请复制错误信息反馈给开发者。"],
  COLLECT: ["采集统计数据", "采集过程中出现异常，未能确定具体原因", checkDashboard],
  READ: ["读取本地数据", "无法读取该账号的本地统计文件", "请检查统计文件是否完整、可读，再刷新本地数据。"],
  WRITE: ["保存本地数据", "无法保存本次统计数据", "请检查磁盘剩余空间和数据目录的写入权限，再重新同步。"],
  UNKNOWN: ["未记录", "历史记录未保存详细失败原因", "请重新同步以获取本次结果和失败详情。"],
};

function describeFailure(code) {
  const [stage, reason, advice] = Object.hasOwn(reasons, code) ? reasons[code] : reasons.UNKNOWN;
  return { stage, reason, advice };
}

function failureCode(error, stage) {
  if (stage === "READ" || stage === "WRITE") return stage;
  return typeof error?.code === "string" && Object.hasOwn(reasons, error.code) ? error.code : "COLLECT";
}

function collectionErrorCode(error, phase) {
  const message = String(error?.message || error);
  if (error?.code === "NOT_LOGGED_IN" || /登录态?已(失效|过期)|请重新登录|(?:^|:\s*)未登录/.test(message)) return "NOT_LOGGED_IN";
  if (/安全验证|验证码|captcha/i.test(message)) return "VERIFICATION";
  if (message === "落地页加载超时") return "PAGE_TIMEOUT";
  if (message === "采集执行超时") return "COLLECT_TIMEOUT";
  if (message.startsWith("未获取有效统计数据")) return "NO_DATA";
  if (/采集脚本未返回有效数据|JSON|Unexpected token/.test(message)) return "INVALID_DATA";
  if (/作品列表|稿件列表|笔记列表|^(work_list|post_list|archives|notes):/.test(message)) return "WORK_LIST";
  if (/^(dashboard|fans_trend|index\/stat|home\/index|home\/merge_v2|userInfo|personal_info):|未能获取作者 uid/.test(message)) return "ACCOUNT_DATA";
  if (/签名函数|未能从页面请求中捕获/.test(message)) return "PAGE_INIT";
  if (phase === "COLLECT" && /Failed to fetch|net::ERR_/.test(message)) return "NETWORK";
  return phase;
}

module.exports = { describeFailure, failureCode, collectionErrorCode };

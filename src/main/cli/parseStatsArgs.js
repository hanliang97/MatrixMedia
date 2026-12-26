"use strict";

import { PLATFORM_ALIASES } from "../../shared/publishPlatforms.js";
import { sanitizeAccountKey } from "../../shared/accountIdentityCore.cjs";

/** 数据统计支持的平台（番茄视频、掘金无数据接口） */
const STATS_CANONICAL = [
  "抖音",
  "视频号",
  "哔哩哔哩",
  "百家号",
  "头条",
  "快手",
  "小红书",
];

export const STATS_CMDS = { stats: "get", "stats-sync": "sync", "stats-work": "work" };

/** 读一个参数值：缺值或下一个 token 是另一个选项时明确报错。
 *  与 parseHistoryArgs.js 的 readValue 保持一致——此前这里用 args[++i] 直接取值，
 *  `--phone --json` 会把 --json 当成分组名，json 标志静默丢失。 */
function readValue(args, i, flag) {
  const v = args[i + 1];
  if (typeof v !== "string" || !v.trim() || /^-/.test(v.trim())) {
    return { ok: false, error: `${flag} 需要一个值，例如 ${flag} <值>` };
  }
  return { ok: true, value: v, next: i + 1 };
}

export function parseStatsArgs(subArgv, action) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }
  const out = { action, platform: null, phone: null, accountId: null, accountKey: null, title: null, workId: null, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--platform" || a === "-p") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.platform = v.value;
      i = v.next;
    } else if (a === "--phone") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.phone = v.value;
      i = v.next;
    } else if (a === "--account-id") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.accountId = v.value.trim();
      i = v.next;
    } else if (a === "--account-key") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.accountKey = sanitizeAccountKey(v.value);
      if (!out.accountKey) return { ok: false, error: "--account-key 需要有效的登录账号键" };
      i = v.next;
    } else if (a === "--title") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.title = v.value;
      i = v.next;
    } else if (a === "--work-id") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.workId = v.value.trim();
      i = v.next;
    } else if (a === "--json") {
      out.json = true;
    } else {
      return {
        ok: false,
        error: `未知参数: ${a}（可用: -p/--platform、--phone、--account-id、--account-key、--title、--work-id、--json）`,
      };
    }
  }

  if (!out.platform) return { ok: false, error: "缺少 -p/--platform" };
  const raw = String(out.platform).trim();
  const pt = PLATFORM_ALIASES[raw] || PLATFORM_ALIASES[raw.toLowerCase()] || raw;
  if (!STATS_CANONICAL.includes(pt)) {
    return {
      ok: false,
      error: `不支持的平台: ${out.platform}（统计支持：${STATS_CANONICAL.join("/")}）`,
    };
  }
  out.platform = pt;

  if (!out.phone && !out.accountId && !out.accountKey) {
    return { ok: false, error: "请提供 --account-id、--account-key 或 --phone（唯一分组/完整账号名）" };
  }
  if (out.phone) out.phone = String(out.phone).trim();

  if (out.action === "work") {
    // 标题与作品 ID 二选一（#195）：同名视频只能按 ID 区分
    if (out.title && out.workId) {
      return { ok: false, error: "--title 与 --work-id 只能二选一" };
    }
    if (!out.title && !out.workId) {
      return { ok: false, error: "stats-work 需要 --title（视频标题）或 --work-id（作品 ID）" };
    }
  }
  return { ok: true, value: out };
}

export function statsHelpText(action) {
  const cmd = Object.keys(STATS_CMDS).find(name => STATS_CMDS[name] === action);
  const usage = {
    get: "读取本地快照中的账号粉丝数据（粉丝/播放/点赞/评论/收藏）",
    sync: "立即采集该账号最新数据并写入本地快照（需该分组此平台已在 GUI 登录）",
    work: "按标题或作品 ID 查询某个视频的发布数据（播放/赞/评/收藏/分享/发布时间）",
  }[action];
  return `
用法: <应用> cli ${cmd} -p <平台> (--account-id <ID> | --account-key <键> | --phone <分组/账号名>)${action === "work" ? " (--title <标题> | --work-id <ID>)" : ""} [选项]

${usage}

选项:
  -p, --platform <id>   平台：dy|抖音、sph|视频号、blbl|哔哩哔哩、bjh|百家号、tt|头条、ks|快手、xhs|小红书
      --phone <id>      旧查询方式。分组下有多个账号时请指定完整账号名或使用 --account-id
      --account-id <ID> 稳定统计账号 ID，可从账号台账的作品明细或统计回执取得
      --account-key <键> MatrixMedia 登录账号键，按指定平台匹配
      --title <标题>    仅 stats-work：完整视频标题
      --work-id <ID>    仅 stats-work：作品 ID，与 --title 二选一；同名视频按 ID 区分
      --json            以 JSON 输出（默认即 JSON，便于脚本消费）
  -h, --help            显示本帮助

定位优先级: --account-id > --account-key > --phone。匹配失败不回退，仅使用启用账号。
退出码: 0 成功, 1 异常（如未登录/未找到）, 2 参数错误

示例:
  matrixmedia cli stats -p sph --phone 123
  matrixmedia cli stats-sync -p dy --account-key A1
  matrixmedia cli stats-work -p ks --phone 123 --title "你家猫也这样睡？"
  matrixmedia cli stats-work -p ks --phone 123 --work-id 9007199254740992
`.trim();
}

"use strict";

import {
  PLATFORM_ALIASES,
  VIDEO_PUBLISH_CANONICAL,
} from "../../shared/publishPlatforms.js";

// 平台别名与可筛选平台列表复用发布侧的单一来源，避免新增平台（如小红书）时这里漏改（#49）
const ARTICLE_ALIASES = { zhihu: "知乎", juejin: "掘金", gzh: "公众号", 微信公众号: "公众号" };
const CANONICAL = [...VIDEO_PUBLISH_CANONICAL, ...Object.values(ARTICLE_ALIASES)];
const STATUS_ALIASES = {
  success: "success",
  ok: "success",
  成功: "success",
  failed: "failed",
  fail: "failed",
  失败: "failed",
  publishing: "publishing",
  发布中: "publishing",
  scheduled: "scheduled",
  native_scheduled: "native_scheduled",
  平台已排期: "native_scheduled",
  定时: "scheduled",
  等待定时发布: "scheduled",
  expired: "expired",
  过期: "expired",
  任务过期: "expired",
  draft: "draft",
  草稿: "draft",
  已保存草稿: "draft",
  draft_unverified: "draft_unverified",
  草稿未核验: "draft_unverified",
  未核验: "draft_unverified",
  drafting: "drafting",
  保存草稿中: "drafting",
  abnormal: "abnormal",
  异常: "abnormal",
  发布异常: "abnormal",
  skipped: "skipped",
  跳过: "skipped",
  已跳过: "skipped",
  login_required: "login_required",
  需重新登录: "login_required",
  登录失效: "login_required",
};

const STATUS_LIST =
  "success|failed|publishing|scheduled|native_scheduled|expired|draft|draft_unverified|drafting|abnormal|skipped|login_required";

/** 带值选项的值不能缺失，也不能是下一个选项（以 - 开头） */
function readValue(args, i, flag) {
  const v = args[i + 1];
  if (v === undefined || (typeof v === "string" && /^-/.test(v))) {
    return { ok: false, error: `${flag} 需要一个值，例如 ${flag} <值>` };
  }
  return { ok: true, value: v, next: i + 1 };
}

/**
 * 校验 YYYY-MM-DD 是否为**真实存在**的日期。
 * 只看正则不够：「2026-02-30」「2026-13-01」都能通过格式检查，
 * 后续被 Date 静默进位成 3 月 2 日 / 次年 1 月，用户查到的数据就错位了（#150）。
 */
function isValidYmd(value) {
  const s = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  // 回读校验：进位过的日期（2 月 30 日 → 3 月 2 日）在这里会被抓出来
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** 严格正整数：拒绝 "30garbage"、"2.5"、"-3" 之类被 parseInt 静默截断的输入 */
function readPositiveInt(args, i, flag, unit) {
  const v = readValue(args, i, flag);
  if (!v.ok) return v;
  if (!/^\d+$/.test(String(v.value).trim()) || parseInt(v.value, 10) < 1) {
    return { ok: false, error: `${flag} 需为正整数${unit ? `（${unit}）` : ""}` };
  }
  return { ok: true, value: parseInt(v.value, 10), next: i + 1 };
}

export function parseHistoryArgs(subArgv) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }

  const out = {
    platform: null,
    phone: null,
    status: null,
    days: 7,
    limit: 50,
    since: null,
    until: null,
    all: false,
    json: false,
  };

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
    } else if (a === "--status" || a === "-s") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.status = v.value;
      i = v.next;
    } else if (a === "--days" || a === "-d") {
      const v = readPositiveInt(args, i, a, "天");
      if (!v.ok) return v;
      out.days = v.value;
      i = v.next;
    } else if (a === "--limit" || a === "-n") {
      const v = readPositiveInt(args, i, a);
      if (!v.ok) return v;
      out.limit = v.value;
      i = v.next;
    } else if (a === "--since") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.since = v.value;
      i = v.next;
    } else if (a === "--until") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.until = v.value;
      i = v.next;
    } else if (a === "--id") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      out.id = v.value;
      i = v.next;
    } else if (a === "--kind" || a === "--export-csv") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      if (a === "--kind") {
        if (!["video", "article"].includes(v.value)) return { ok: false, error: "--kind 仅支持 video 或 article" };
        out.textType = v.value === "video" ? "local" : "article";
      } else {
        if (v.value !== "auto" && !/\.csv$/i.test(v.value)) return { ok: false, error: "--export-csv 需要 .csv 文件路径或 auto" };
        out.exportCsv = v.value;
      }
      i = v.next;
    } else if (a === "--refresh-links" || a === "--recheck-links") {
      out.refreshLinks = true;
      if (a === "--recheck-links") out.recheckLinks = true;
    } else if (a === "--all") {
      // 读全部历史（不限天数）。--days 默认 7，脚本里想拉全量时用它
      out.all = true;
    } else if (a === "--json") {
      out.json = true;
    } else {
      return {
        ok: false,
        error: `未知参数: ${a}（可用: -p/--platform、--phone、-s/--status、-d/--days、-n/--limit、--since、--until、--all、--id、--kind、--refresh-links、--recheck-links、--export-csv、--json）`,
      };
    }
  }

  if (out.platform) {
    const raw = String(out.platform).trim();
    const pt = ARTICLE_ALIASES[raw.toLowerCase()] || PLATFORM_ALIASES[raw] || PLATFORM_ALIASES[raw.toLowerCase()] || raw;
    if (!CANONICAL.includes(pt)) {
      return { ok: false, error: `未知平台: ${out.platform}` };
    }
    out.platform = pt;
  }

  if (out.status) {
    const raw = String(out.status).trim().toLowerCase();
    const st = STATUS_ALIASES[raw] || STATUS_ALIASES[String(out.status).trim()];
    if (!st) {
      return { ok: false, error: `未知状态: ${out.status}（支持 ${STATUS_LIST}）` };
    }
    out.status = st;
  }

  if (out.since && !isValidYmd(out.since)) {
    return { ok: false, error: "--since 需为有效的 YYYY-MM-DD 日期" };
  }
  if (out.until && !isValidYmd(out.until)) {
    return { ok: false, error: "--until 需为有效的 YYYY-MM-DD 日期" };
  }
  // 起止倒置会让区间变成空集、静默返回「无记录」，用户以为没数据（#150）
  if (out.since && out.until && out.since > out.until) {
    return { ok: false, error: `--since (${out.since}) 不能晚于 --until (${out.until})` };
  }

  return { ok: true, value: out };
}

export function historyHelpText() {
  return `
用法: <应用> cli history [选项]

查看本机发布记录（与 GUI「视频管理」同源）。
数据来源：<Documents>/MatrixMedia/data/pushData/YYYY-MM-DD.json。

选项:
  -p, --platform <id>   仅列某个平台：dy|抖音、tt|头条、ks|快手、blbl|哔哩哔哩、bjh|百家号、sph|视频号、xhs|小红书、fqsp|番茄视频、zhihu|知乎、juejin|掘金、gzh|公众号
      --phone <id>      仅列某个手机号
  -s, --status <s>      仅列某个状态：success|failed|publishing|scheduled|native_scheduled|expired|
                          draft|draft_unverified|drafting|abnormal|skipped|login_required
                          （中文同义：成功|失败|发布中|等待定时发布|平台已排期|任务过期|
                          已保存草稿|草稿未核验|保存草稿中|发布异常|已跳过|需重新登录）
  -d, --days <n>        读取最近 N 天，默认 7；与 --since/--until 冲突时以 since/until 为准
      --all             读取全部历史（不限天数，等价于把所有日期文件都读进来）
      --id <id>         仅查看指定发布记录
      --kind <类型>     video 视频或 article 文章，默认两者
      --refresh-links   补查筛选结果中缺失的作品链接，需要对应账号已登录
      --recheck-links   重新核对筛选结果中的作品，包括已有链接，检查是否仍在平台列表中
      --export-csv <路径|auto>  导出筛选结果，auto 保存至文档/MatrixMedia/exports，不覆盖已有文件
      --since <date>    起始日期（含），YYYY-MM-DD
      --until <date>    结束日期（含），YYYY-MM-DD
  -n, --limit <n>       最多输出条数，默认 50（按时间倒序）
      --json            以 JSON 输出
  -h, --help            显示本帮助

退出码: 0 正常输出, 1 异常, 2 参数错误

示例:
  matrixmedia cli history
  matrixmedia cli history -p dy -d 30 -s failed
  matrixmedia cli history --kind article --refresh-links --export-csv auto --json
  matrixmedia cli history --since 2026-04-01 --until 2026-04-18 --json
`.trim();
}

"use strict";

import { resolvePublishPlatform, VIDEO_PUBLISH_CANONICAL } from "../../shared/publishPlatforms.js";

const ARTICLE_ALIASES = {
  juejin: "掘金",
  jj: "掘金",
  gzh: "公众号",
  微信公众号: "公众号",
  zhihu: "知乎",
  知乎: "知乎",
  掘金: "掘金",
};

const CANONICAL = [...VIDEO_PUBLISH_CANONICAL, ...Object.values(ARTICLE_ALIASES)];

/** 读一个参数值：缺值或下一个 token 是另一个选项时明确报错。
 *  与 parseStatsArgs.js / parseHistoryArgs.js 的 readValue 保持一致——此前这里用
 *  args[++i] 直接取值，`--phone --json` 会把 --json 当成手机号、json 标志静默丢失，
 *  `--platform` 在末尾缺值则静默返回全部账号。 */
function readValue(args, i, flag) {
  const v = args[i + 1];
  if (typeof v !== "string" || !v.trim() || /^-/.test(v.trim())) {
    return { ok: false, error: `${flag} 需要一个值，例如 ${flag} <值>` };
  }
  return { ok: true, value: v, next: i + 1 };
}

export function parseAccountsArgs(subArgv) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }

  const out = {
    platform: null,
    phone: null,
    json: false,
    outFile: null,
    onlyLoggedIn: false,
    onlyLoggedOut: false,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--platform" || a === "-p" || a === "--phone" || a === "--out") {
      const v = readValue(args, i, a);
      if (!v.ok) return v;
      if (a === "--phone") out.phone = v.value;
      else if (a === "--out") out.outFile = v.value;
      else out.platform = v.value;
      i = v.next;
    } else if (a === "--json") {
      out.json = true;
    } else if (a === "--logged-in") {
      out.onlyLoggedIn = true;
    } else if (a === "--logged-out") {
      out.onlyLoggedOut = true;
    } else if (a === "--all") {
      // accounts 默认就返回全部账号，--all 只为兼容脚本传参，不做过滤
      out.all = true;
    } else {
      return {
        ok: false,
        error: `未知参数: ${a}（可用: -p/--platform、--phone、--json、--out、--logged-in、--logged-out、--all）`,
      };
    }
  }

  if (out.onlyLoggedIn && out.onlyLoggedOut) {
    return { ok: false, error: "--logged-in 与 --logged-out 互斥" };
  }

  if (out.platform) {
    const raw = String(out.platform).trim();
    const pt = ARTICLE_ALIASES[raw.toLowerCase()] || resolvePublishPlatform(raw);
    if (!CANONICAL.includes(pt)) {
      return { ok: false, error: `未知平台: ${out.platform}` };
    }
    out.platform = pt;
  }

  return { ok: true, value: out };
}

export function accountsHelpText() {
  return `
用法: <应用> cli accounts [选项]

读取 GUI 维护的账号树。小红书按所选浏览器读取登录验证记录，查询不会续期。
数据来源：<Documents>/MatrixMedia/data/account/*.json（与 GUI 共用）。

选项:
  -p, --platform <id>   仅列某个平台：dy|抖音、tt|头条、ks|快手、blbl|哔哩哔哩、bjh|百家号、sph|视频号、xhs|小红书、juejin|掘金、zhihu|知乎、gzh|公众号、fqsp|番茄视频
      --phone <id>      仅列某个手机号（支持前缀匹配完整 phone 字段）
      --logged-in       仅显示已登录账号
      --logged-out      仅显示未登录/已失效账号
      --json            以 JSON 输出（便于脚本消费）
      --out <file>      配合 --json：JSON 写入文件而非 stdout（console 会混入启动日志行，无法直接解析）
  -h, --help            显示本帮助

退出码: 0 正常输出, 1 异常, 2 参数错误

示例:
  matrixmedia cli accounts
  matrixmedia cli accounts -p dy --json
  matrixmedia cli accounts --phone 13800138000 --logged-out
`.trim();
}

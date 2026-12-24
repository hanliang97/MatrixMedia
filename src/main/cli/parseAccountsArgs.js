"use strict";

const PLATFORM_ALIASES = {
  dy: "抖音",
  douyin: "抖音",
  抖音: "抖音",
  sph: "视频号",
  视频号: "视频号",
  blbl: "哔哩哔哩",
  bilibili: "哔哩哔哩",
  哔哩哔哩: "哔哩哔哩",
  bjh: "百家号",
  百家号: "百家号",
  tt: "头条",
  toutiao: "头条",
  头条: "头条",
  ks: "快手",
  kuaishou: "快手",
  快手: "快手",
  juejin: "掘金",
  jj: "掘金",
  gzh: "公众号",
  微信公众号: "公众号",
  zhihu: "知乎",
  知乎: "知乎",
  掘金: "掘金",
  fqsp: "番茄视频",
  fanqie: "番茄视频",
  fq: "番茄视频",
  番茄视频: "番茄视频",
};

const CANONICAL = ["抖音", "视频号", "哔哩哔哩", "百家号", "头条", "快手", "掘金", "知乎", "公众号", "番茄视频"];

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
    if (a === "--platform" || a === "-p") {
      out.platform = args[++i];
    } else if (a === "--phone") {
      out.phone = args[++i];
    } else if (a === "--json") {
      out.json = true;
    } else if (a === "--out") {
      out.outFile = args[++i];
      if (!out.outFile) {
        return { ok: false, error: "--out 需要文件路径" };
      }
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
    const pt = PLATFORM_ALIASES[raw] || PLATFORM_ALIASES[raw.toLowerCase()] || raw;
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

读取 GUI 维护的账号树，对每个账号用 session.fromPartition 查登录 cookie，输出登录态。
数据来源：<Documents>/MatrixMedia/data/account/*.json（与 GUI 共用）。

选项:
  -p, --platform <id>   仅列某个平台：dy|抖音、tt|头条、ks|快手、blbl|哔哩哔哩、bjh|百家号、sph|视频号、juejin|掘金、zhihu|知乎、gzh|公众号、fqsp|番茄视频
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

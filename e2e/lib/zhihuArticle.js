// 知乎只支持公开发布。普通 --yes 仅查登录，不能代替指定账号和明确的公开发布选项。
const fs = require("fs");
const path = require("path");
const { fetchAccounts, runCli, parseReceipt } = require("./cli");
const { artifactsRoot } = require("./config");

module.exports = async function runZhihuArticle(flags, buildCommand) {
  if (flags.confirmPublic && (!flags.phone || !flags.article)) {
    throw new Error("知乎公开验证必须指定 --phone 和 --article");
  }
  if (flags.dryRun) {
    console.log(flags.confirmPublic ? "将通过 publish-article 提交一篇知乎文章" : "仅查询知乎账号登录状态");
    return 0;
  }
  const dir = path.join(artifactsRoot(), `zhihu-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const report = (result, message, code, receipt = null) => {
    const text = `# 知乎文章验证\n\n${result}\n\n${message}\n`;
    fs.writeFileSync(path.join(dir, "report.md"), text);
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify({ result, message, receipt }, null, 2));
    console.log(`${text}\n报告 ${path.join(dir, "report.md")}`);
    return code;
  };
  const query = buildCommand(["accounts", "--json", "-p", "zhihu", ...(flags.phone ? ["--phone", flags.phone] : [])]);
  const { accounts, raw } = await fetchAccounts(query.cmd, query.args, { cwd: query.cwd });
  if (raw.code !== 0) return report("FAIL", `账号查询失败，退出码 ${raw.code}`, 1);
  const matches = accounts.filter(a => a.pt === "知乎" && a.loggedIn && (!flags.phone || a.phone === flags.phone));
  if (!matches.length) return report("SKIPPED", "未找到已登录的知乎账号。未上传文档，未公开发布。", 0);
  if (!flags.confirmPublic) return report("PREFLIGHT_ONLY", "知乎已登录，未指定 --confirm-public，未提交文章。", 0);
  if (matches.length !== 1) return report("FAIL", "未能唯一确定知乎账号，未提交文章。", 1);
  const pub = buildCommand(["publish-article", "-p", "zhihu", "--phone", flags.phone, "--file", path.resolve(flags.article),
    ...(flags.cover ? ["--cover", path.resolve(flags.cover)] : []),
    ...(flags.zhihuStatement ? ["--zhihu-statement", flags.zhihuStatement] : [])]);
  const run = await runCli(pub.cmd, pub.args, { cwd: pub.cwd, timeoutMs: flags.timeout * 1000 });
  const receipt = parseReceipt(run.stdout);
  if (run.code === 0 && receipt && receipt.status === true) {
    const verified = receipt.publishVerified && receipt.publishWorkUrl;
    return report(verified ? "PASS_VERIFIED" : receipt.reviewStatus === "pending" ? "REVIEW_PENDING" : "SUBMITTED",
      `CLI 退出码 0。${receipt.message}`, 0, receipt);
  }
  const uncertain = run.code === 4 || run.timedOut || !receipt;
  return report(uncertain ? "NEEDS_ATTENTION" : "FAIL",
    `CLI 退出码 ${run.code}。${receipt?.message || "没有收到明确回执，请先核对创作中心，避免重发。"}`, 1, receipt);
};

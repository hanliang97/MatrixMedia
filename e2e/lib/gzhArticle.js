"use strict";

const fs = require("fs");
const path = require("path");
const { createGzhFixture } = require("./gzhFixture");
const { fetchAccounts, runCli, parseReceipt } = require("./cli");
const { artifactsRoot } = require("./config");

module.exports = async function runGzhArticle(flags, buildCommand) {
  if (flags.confirmDraft && !flags.phone) {
    throw new Error("公众号草稿验证必须指定 --phone");
  }
  if (flags.dryRun) {
    console.log(flags.confirmDraft
      ? "将通过 publish-article 上传合成 Word 和封面并保存公众号测试草稿"
      : "仅查询公众号账号登录状态，不上传文档");
    return 0;
  }

  const dir = path.join(artifactsRoot(), `gzh-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  const report = (result, message, code, receipt = null) => {
    const text = `# 公众号文章验证\n\n${result}\n\n${message}\n`;
    fs.writeFileSync(path.join(dir, "report.md"), text);
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify({ result, message, receipt }, null, 2));
    console.log(`${text}\n报告 ${path.join(dir, "report.md")}`);
    return code;
  };

  const query = buildCommand(["accounts", "--json", "-p", "gzh",
    ...(flags.phone ? ["--phone", flags.phone] : [])]);
  const { accounts, raw } = await fetchAccounts(query.cmd, query.args, { cwd: query.cwd });
  if (raw.code !== 0) return report("FAIL", `账号查询失败，退出码 ${raw.code}`, 1);
  const matches = accounts.filter(account => account.pt === "公众号" && account.loggedIn &&
    (!flags.phone || account.phone === flags.phone));
  if (!matches.length) return report("SKIPPED", "未找到已登录的公众号账号。未上传文档，未保存草稿。", 0);
  if (!flags.confirmDraft) return report("PREFLIGHT_ONLY", "本地检测到公众号登录记录，尚未验证后台会话。未指定 --confirm-draft，未上传文档。", 0);
  if (matches.length !== 1) return report("FAIL", "未能唯一确定公众号账号，未上传文档。", 1);

  const fixture = createGzhFixture(path.join(dir, "fixture"), `MM-E2E-公众号-${Date.now()}`);
  const publish = buildCommand(["publish-article", "-p", "gzh", "--phone", flags.phone,
    "--file", fixture.file, "--cover", fixture.cover, "--summary", "这是一段自定义分享摘要，用于核对草稿重新打开后的内容。", "--draft"]);
  const run = await runCli(publish.cmd, publish.args, { cwd: publish.cwd, timeoutMs: flags.timeout * 1000 });
  const receipt = parseReceipt(run.stdout);
  if (run.code === 0 && receipt?.status === true && receipt.publishMode === "draft" && receipt.draftVerified === true) {
    return report("PASS_VERIFIED", `CLI 退出码 0，draftVerified=true。${receipt.message}\n\n测试标题 ${fixture.articleTitle}`, 0, receipt);
  }
  if (run.code === 5 || receipt?.loginRequired) {
    return report("LOGIN_REQUIRED", "公众号后台要求重新登录，请在账号管理中扫码后再验证。", 1, receipt);
  }
  if (receipt && receipt.draftVerified === false) {
    return report("NEEDS_ATTENTION", `草稿保存结果未核验。${receipt.message || "请检查公众号草稿箱。"}`, 1, receipt);
  }
  return report(run.timedOut || !receipt ? "NEEDS_ATTENTION" : "FAIL",
    `CLI 退出码 ${run.code}。${receipt?.message || "没有收到明确回执，请先检查公众号草稿箱。"}`, 1, receipt);
};

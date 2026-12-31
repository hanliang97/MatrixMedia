"use strict";

require("@babel/register")({
  extensions: [".js"],
  babelrc: false,
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const { parseStatsArgs, statsHelpText } = require("../src/main/cli/parseStatsArgs.js");

for (const [command, action, description] of [
  ["stats", "get", "读取本地快照中的账号粉丝数据"],
  ["stats-sync", "sync", "立即采集该账号最新数据并写入本地快照"],
  ["stats-work", "work", /按标题(?:或作品 ID )?查询某个视频的发布数据/],
]) {
  for (const flag of ["--help", "-h"]) {
    assert.deepEqual(parseStatsArgs([flag], action), { ok: true, value: { help: true } });
  }
  const help = statsHelpText(action);
  assert.ok(help.includes(`用法: <应用> cli ${command} -p`), `${command} 用法缺少命令名`);
  assert.ok(typeof description === "string" ? help.includes(description) : description.test(help), `${command} --help 未显示对应功能说明`);
  assert.ok(!help.includes("undefined"), `${command} --help 不应显示 undefined`);
}

console.log("✓ 三条统计命令的帮助都显示对应功能说明");

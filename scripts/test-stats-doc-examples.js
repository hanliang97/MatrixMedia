"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

for (const file of ["README.md", "docs/cli.md"]) {
  const markdown = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const section = file === "README.md"
    ? markdown.slice(markdown.indexOf("# 数据统计："))
    : markdown.slice(markdown.indexOf("## 数据统计命令"));
  assert.ok(section, `${file}: 缺少数据统计示例`);
  const commands = section.split("\n").filter((line) => /^matrixmedia cli stats(?:-sync|-work)?\s/.test(line)).slice(0, 3);
  assert.deepEqual(commands.map((line) => line.split(" ")[2]), ["stats-sync", "stats", "stats-work"]);
  const accounts = commands.map((line) => line.match(/-p (\S+) --account-id (\S+)/)?.slice(1));
  assert.ok(accounts.every((account) => account && account[0] === accounts[0][0] && account[1] === accounts[0][1]),
    `${file}: 数据统计示例使用了不同平台或账号 ID`);
  assert.match(commands[2], /--title "刚采集的视频完整标题"/);
}

console.log("README 和 CLI 手册的数据统计示例一致");

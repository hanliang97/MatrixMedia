import assert from "node:assert/strict";
import { parseStatsArgs, statsHelpText } from "../src/main/cli/parseStatsArgs.js";

const descriptions = {
  stats: ["get", "读取本地快照中的账号粉丝数据"],
  "stats-sync": ["sync", "立即采集该账号最新数据并写入本地快照"],
  "stats-work": ["work", "按标题查询某个视频的发布数据"],
};

for (const [command, [action, description]] of Object.entries(descriptions)) {
  for (const flag of ["-h", "--help"]) {
    assert.deepEqual(parseStatsArgs([flag], action), {
      ok: true, value: { help: true },
    });
  }
  const help = statsHelpText(command);
  assert.match(help, new RegExp(`用法: <应用> cli ${command} -p`));
  assert.ok(help.includes(description), `${command} 缺少帮助说明`);
  assert.ok(!help.includes("undefined"), `${command} 出现 undefined`);
}

console.log("stats、stats-sync、stats-work 帮助内容正确");

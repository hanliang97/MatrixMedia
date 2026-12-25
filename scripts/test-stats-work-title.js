"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function main() {
  // 在 Node 20 下原样加载 ES 模块，无需启动 Electron 或写入编译缓存。
  const source = fs.readFileSync(path.join(__dirname, "../src/shared/workStatsMatch.js"), "base64");
  const { findWorkByTitle } = await import(`data:text/javascript;base64,${source}`);

  const works = [
    { workId: "prefix", title: "山间 漫步 第二集" },
    { workId: "joined", title: "山间漫步" },
    { workId: "exact", title: "山间\u3000\t漫\u200B步" },
  ];
  assert.equal(
    findWorkByTitle(works, " 山间  漫步 ")?.workId,
    "exact",
    "归一化后应保留词间空格，精确命中优先于更靠前的前缀命中"
  );
  assert.equal(findWorkByTitle(works, "山\u200C间 漫步"), null, "保留零宽非连接符，不误匹配不同标题");
  assert.equal(findWorkByTitle([{ title: "" }], "\uFEFF \u200B\t"), null, "空查询不能命中空标题");

  // 𠮷 占两个 UTF-16 码元，但只算一个码点；四码点门槛只限制前缀匹配。
  const short = "𠮷野游";
  const description = { workId: "description", title: `${short} #旅行` };
  assert.equal(findWorkByTitle([description], short), null, "三码点标题不能按前缀匹配");
  assert.equal(
    findWorkByTitle([{ ...description, itemTitle: "𠮷野\u200B游" }], short)?.workId,
    "description",
    "短标题仍可精确匹配归一化后的 itemTitle"
  );

  const series = [
    { workId: "newer", title: "𠮷野游记#春天" },
    { workId: "older", title: "𠮷野游记 冬日篇" },
  ];
  assert.equal(
    findWorkByTitle([series[0]], "𠮷野游记")?.workId,
    "newer",
    "恰好四个码点时允许匹配唯一的前缀候选"
  );
  assert.equal(findWorkByTitle(series, "𠮷野游记"), null, "多个前缀候选无法区分时不返回任何一条");

  const episode = {
    workId: "episode-2",
    title: "周末探店 第二集 这次吃面 #美食",
    itemTitle: "周末探店 第二集",
    play: 9831,
  };
  const legacy = { workId: "legacy", title: "周末探店 老街小吃 #美食", play: 318 };
  const mixed = [episode, legacy];
  assert.equal(findWorkByTitle([episode], "周末探店"), null, "有短标题的第二集不能按系列名前缀命中");
  assert.equal(findWorkByTitle(mixed, "周末探店")?.play, 318, "第二集不应干扰旧记录的唯一前缀匹配");
  assert.equal(
    findWorkByTitle([{ ...legacy, itemTitle: " \uFEFF\u200B\t" }], "周末探店")?.play,
    318,
    "归一化后为空的短标题仍允许前缀匹配"
  );
  assert.equal(findWorkByTitle(mixed, episode.itemTitle), episode, "短标题仍能精确命中第二集");
  assert.equal(findWorkByTitle(mixed, episode.title), episode, "完整拼接串仍能精确命中第二集");
  assert.equal(
    findWorkByTitle([episode, { ...episode, workId: "duplicate" }], episode.itemTitle),
    null,
    "多条记录的短标题完全相同时不能任选一条"
  );

  console.log("test-stats-work-title: 全部断言通过");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

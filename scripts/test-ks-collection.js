"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const { isCollectionSupportedPlatform } = require("../src/shared/videoCollection");
const { parsePublishArgs, publishBodyToArgv } = require("../src/main/cli/parsePublishArgs");
const { selectKsCollection, verifyKsCollection } = require("../src/main/services/upLoad/ksCollection");

async function main() {
  assert.ok(isCollectionSupportedPlatform("快手"));
  const args = publishBodyToArgv({
    platform: "ks", phone: "1-快手", file: "./demo.mp4", title: "测试", collectionName: "日常",
  });
  const parsed = parsePublishArgs(args);
  assert.ok(parsed.ok, parsed.error);
  assert.strictEqual(parsed.value.collection, "日常");
  assert.strictEqual(await selectKsCollection({}, { data: {} }), "");
  await assert.rejects(selectKsCollection({}, { collection: "选择合集" }), /占位/);

  const page = {
    names: ["日常记录", "日常"],
    async evaluate(fn, action, expected) {
      if (action === "list") return { names: this.names };
      if (action === "pick") this.text = this.names[expected.index];
      if (action === "read") return { text: this.text };
      assert.ok(["list", "pick", "read", "open"].includes(action));
      return {};
    },
  };
  const data = { data: { collection: " 日\u200b常 " } };
  const target = await selectKsCollection(page, data);
  assert.strictEqual(target, "日常");
  assert.strictEqual(page.text, target);
  await verifyKsCollection(page, target);
  page.text = "日常记录";
  await assert.rejects(verifyKsCollection(page, target), /回读不一致/);

  for (const [names, error] of [
    [[], /暂无可选/],
    [["日常记录"], /未找到/],
    [["日常", "日常"], /同名/],
  ]) {
    page.names = names;
    await assert.rejects(selectKsCollection(page, data), (e) => e.noRetry && error.test(e.message));
    assert.strictEqual(page.text, "日常记录");
  }
  console.log("test-ks-collection passed");
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

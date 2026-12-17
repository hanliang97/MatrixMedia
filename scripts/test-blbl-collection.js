"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const { parsePublishArgs, publishBodyToArgv } = require("../src/main/cli/parsePublishArgs");
const { getPublishAttemptLimit } = require("../src/shared/xhsPublishPolicy");
const { selectBlblVideoCollection } = require("../src/main/services/upLoad/blblCollection");
const { clickBlblDraft } = require("../src/main/services/upLoad/blbl");

const args = ["-p", "blbl", "--phone", "demo", "-f", "/tmp/demo.mp4", "-t", "测试"];
const value = parsePublishArgs([...args, "--collection", "  第一 季  ", "--draft"]).value;
assert.equal(value.collection, "第一 季");
assert.equal(value.draft, true);
assert.equal(parsePublishArgs([...args, "--collection", "--draft"]).ok, false);
assert.equal(parsePublishArgs([...args, "--collection=-系列"]).value.collection, "-系列");
for (const key of ["collection", "collectionName", "collection-name"]) {
  const parsed = parsePublishArgs(publishBodyToArgv({
    platform: "blbl", phone: "demo", title: "测试", file: "/tmp/demo.mp4",
    [key]: "-系列", draft: true,
  }));
  assert.equal(parsed.value.collection, "-系列");
  assert.equal(parsed.value.draft, true);
}
assert.equal(getPublishAttemptLimit({ pt: "哔哩哔哩", data: { collection: "第一季" } }), 1);
assert.equal(getPublishAttemptLimit({ pt: "哔哩哔哩", data: {} }), 5);

// 执行页面回调本身，覆盖组件的展开、选中后收起和重复点击取消选择的行为。
function fixture(names, opts = {}) {
  let expanded = false;
  let selected = opts.initial || "";
  let reads = 0;
  const clicks = [];
  const box = { getClientRects: () => [{}], matches: () => false };
  const trigger = {
    ...box,
    click() { expanded = !expanded; },
    matches: () => !!opts.locked,
  };
  const root = {
    ...box,
    querySelector: (s) => s === ".season-enter" ? trigger : expanded ? {} : null,
  };
  const row = (name) => ({
    ...box,
    querySelector: (s) => s === ".season-item-title" ? { textContent: name } : null,
    matches: () => opts.disabled === name,
    closest: () => root,
    classList: { contains: (s) => s === "season-item-active" && selected === name },
    click() {
      clicks.push(name);
      selected = selected === name ? "" : opts.readback || name;
      expanded = false;
    },
  });
  const draft = {
    ...box, textContent: opts.label || "存草稿",
    matches: () => !!opts.busy,
    click() { clicks.push("存草稿"); },
  };
  global.document = {
    querySelectorAll(s) {
      if (s === ".video-season .season-select") return opts.noAccess ? [] : [root];
      if (s === ".video-season-tip") return opts.noAccess ? [box] : [];
      if (s.endsWith(".season-enter-text-name")) return [{ ...box, textContent: selected, closest: () => root }];
      if (s.endsWith(".season-item")) return names.map(row);
      if (s === ".submit-container .submit-draft") return Array(opts.buttons ?? 1).fill(draft);
      throw new Error("意外的选择器 " + s);
    },
  };
  return {
    clicks,
    evaluate: (fn, ...values) => Promise.resolve(fn(...values)),
    async waitForSelector() { if (!names.length || !expanded) throw new Error("空列表"); },
    async $$eval(s, fn, ...values) {
      if (++reads === 2 && opts.reorder) names.reverse();
      return fn(document.querySelectorAll(s), ...values);
    },
    async $eval(s, fn) {
      assert.ok(s.endsWith(".season-list"));
      fn({ scrollHeight: 350 });
      names.push(...opts.more);
    },
    async waitForResponse(test) {
      assert.ok(test({ url: () => "https://example.org/web/seasons?pn=2" }));
      return { json: async () => ({ code: 0, data: { seasons: opts.more } }) };
    },
    async waitForTimeout(ms) { now += ms; },
  };
}

let now = 0;
async function main() {
  await selectBlblVideoCollection(null, undefined);
  await selectBlblVideoCollection(null, "  ");
  await assert.rejects(() => selectBlblVideoCollection(null, "\u200b"), { noRetry: true, message: /完整名称/ });
  const page = fixture(["第一季预告", "第\u200b一季"]);
  await selectBlblVideoCollection(page, "第一季");
  await clickBlblDraft(page);
  assert.deepEqual(page.clicks, ["第\u200b一季", "存草稿"]);
  const active = fixture(["第一季"], { initial: "第一季" });
  await selectBlblVideoCollection(active, "第一季");
  assert.deepEqual(active.clicks, []);

  const many = Array.from({ length: 50 }, (_, i) => "合集" + i);
  const second = fixture(many.slice(), { more: ["第一季"] });
  await selectBlblVideoCollection(second, "第一季");
  assert.deepEqual(second.clicks, ["第一季"]);
  for (const [names, opts, pattern] of [
    [[], {}, /未加载/],
    [[], { noAccess: true }, /未开通/],
    [["第一季预告"], {}, /未找到/],
    [["第一季", "第一季"], {}, /同名/],
    [[...many.slice(1), "第一季"], { more: ["第一季"] }, /同名/],
    [["第一季"], { locked: true }, /不可选择/],
    [["第一季"], { disabled: "第一季" }, /不可用/],
    [["第一季", "第二季"], { reorder: true }, /已变化/],
    [["第一季"], { readback: "第一季预告" }, /回读不一致/],
  ]) {
    const p = fixture(names, opts);
    await assert.rejects(async () => {
      await selectBlblVideoCollection(p, "第一季");
      await clickBlblDraft(p);
    }, (e) => e.noRetry === true && pattern.test(e.message));
    assert.deepEqual(p.clicks, opts.readback ? ["第一季"] : []);
  }
  for (const opts of [{ buttons: 0 }, { buttons: 2 }, { label: "立即投稿" }, { busy: true }]) {
    const p = fixture([], opts);
    await assert.rejects(() => clickBlblDraft(p), { noRetry: true });
    assert.deepEqual(p.clicks, []);
  }
  console.log("test-blbl-collection passed");
}

const realNow = Date.now;
Date.now = () => now;
global.getComputedStyle = () => ({ visibility: "visible" });
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => {
  Date.now = realNow;
  delete global.document;
  delete global.getComputedStyle;
});

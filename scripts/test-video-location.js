"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { buildSync } = require("esbuild");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "test/.cache");
fs.mkdirSync(outDir, { recursive: true });

const argsBundle = path.join(outDir, "parsePublishArgs-video-location.cjs");
const locationBundle = path.join(outDir, "videoLocation.cjs");
const poiBundle = path.join(outDir, "locationPoi.cjs");
const minifiedPoiBundle = path.join(outDir, "locationPoi.min.cjs");
buildSync({
  entryPoints: [path.join(root, "src/main/cli/parsePublishArgs.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: argsBundle,
});
buildSync({
  entryPoints: [path.join(root, "src/shared/videoLocation.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: locationBundle,
});
buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/locationPoi.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: poiBundle,
});
buildSync({
  entryPoints: [path.join(root, "src/main/services/upLoad/locationPoi.js")],
  bundle: true,
  minify: true,
  platform: "node",
  format: "cjs",
  outfile: minifiedPoiBundle,
});

const {
  parsePublishArgs,
  parsePublishRequest,
  parseMultiPublishRequest,
  publishBodyToArgv,
} = require(argsBundle);
const { validateVideoLocation } = require(locationBundle);
const { resolveUniquePoi } = require(poiBundle);

// 生产压缩后，在隔离的页面中运行真实回调；点击前列表新增同名地点必须中止。
for (const bundle of [poiBundle, minifiedPoiBundle]) {
  const { locationDom } = require(bundle);
  const candidate = { name: "天河公园", address: "甲" };
  let clicks = 0;
  const node = (value) => ({
    innerText: value,
    getClientRects: () => [{}],
    getAttribute: () => null,
    closest: () => null,
    querySelector: (selector) => selector === ".location-item-info .name" ? {} : null,
    click() { clicks++; },
  });
  const rows = [node("天河公园\n甲")];
  const list = { ...node(), querySelector: () => ({}), querySelectorAll: () => rows };
  const input = { ...node(), value: "天河公园" };
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector.startsWith("input") ? [input] : [list],
  };
  const pick = () => vm.runInNewContext(`(${locationDom.toString()})(request)`, {
    document, getComputedStyle: () => ({}),
    request: { platform: "sph", action: "pick", candidate },
  });
  assert.equal(pick(), true);
  rows.push(node("天河公园\n乙"));
  assert.equal(pick(), false);
  rows.shift();
  assert.equal(pick(), false, "点击前地址变化必须中止");
  assert.equal(clicks, 1);
}
assert.equal(resolveUniquePoi([{ name: "天河公园", address: "天河区" }], "天河公园").ok, true);
assert.equal(resolveUniquePoi([{ name: "天河公园东门", address: "天河区" }], "天河公园").ok, false,
  "similar names must not pass exact POI matching");
assert.equal(
  resolveUniquePoi(
    [
      { name: "天河公园", address: "天河区甲" },
      { name: "天河公园", address: "天河区乙" },
    ],
    "天河公园"
  ).ok,
  false,
  "distinct POIs with the same name must be rejected as ambiguous"
);

function baseArgs(platform = "dy") {
  return ["-p", platform, "--phone", "13800138000", "-f", "./v.mp4", "-t", "标题"];
}

assert.deepStrictEqual(validateVideoLocation("dy", "  "), { ok: true, value: "" });
assert.deepStrictEqual(validateVideoLocation("bjh", "天河公园"), { ok: true, value: "" });
assert.deepStrictEqual(validateVideoLocation("快手", "广东省/广州市/天河区|天河公园"), {
  ok: true,
  value: "广东省/广州市/天河区|天河公园",
});
assert.deepStrictEqual(validateVideoLocation("ks", "天河公园"), {
  ok: true,
  value: "天河公园",
});
assert.deepStrictEqual(validateVideoLocation("dy", "广东省/广州市/天河区|天河公园"), {
  ok: true,
  value: "天河公园",
});
assert.deepStrictEqual(validateVideoLocation("视频号", "广东省/广州市|天河公园"), {
  ok: true,
  value: "天河公园",
});
assert.equal(validateVideoLocation("dy", "a/b/c/d|公园").ok, false);
assert.equal(validateVideoLocation("ks", "广东省//天河区|公园").ok, false);
assert.equal(validateVideoLocation("dy", "公园", true).ok, false);

const cliAddress = parsePublishArgs([
  ...baseArgs("ks"),
  "--address",
  "广东省/广州市/天河区|天河公园",
  "--draft",
]);
assert.equal(cliAddress.ok, true);
assert.equal(cliAddress.value.address, "广东省/广州市/天河区|天河公园");
assert.equal(cliAddress.value.draft, true, "--address must leave the following --draft flag intact");

const cliEquals = parsePublishArgs([...baseArgs("dy"), "--address=天河公园"]);
assert.equal(cliEquals.ok, true);
assert.equal(cliEquals.value.address, "天河公园");

for (const followingFlag of ["--draft", "--title"]) {
  const missing = parsePublishArgs([...baseArgs(), "--address", followingFlag]);
  assert.equal(missing.ok, false, `--address must not consume ${followingFlag}`);
  assert.match(missing.error, /--address/);
}

const ignored = parsePublishArgs([...baseArgs("bjh"), "--address", "天河公园"]);
assert.equal(ignored.ok, true);
assert.equal(ignored.value.address, "");

const dyProductConflict = parsePublishArgs([
  ...baseArgs("dy"),
  "--short-title",
  "商品短题",
  "--dy-product-url",
  "https://haohuo.jinritemai.com/item/123",
  "--address",
  "天河公园",
]);
assert.equal(dyProductConflict.ok, false);
assert.match(dyProductConflict.error, /商品挂车/);

const httpSingle = parsePublishRequest({
  platform: "dy",
  phone: "13800138000",
  file: "./v.mp4",
  title: "标题",
  address: "天河公园",
});
assert.equal(httpSingle.ok, true);
assert.equal(httpSingle.value.address, "天河公园");
assert.ok(publishBodyToArgv({ address: "天河公园" }).includes("--address"));

const httpMulti = parseMultiPublishRequest({
  phone: "13800138000",
  file: "./v.mp4",
  title: "标题",
  address: "天河公园",
  platforms: [
    { platform: "dy" },
    { platform: "sph", address: "珠江公园" },
  ],
});
assert.equal(httpMulti.ok, true);
assert.deepStrictEqual(
  httpMulti.value.map((item) => item.address),
  ["天河公园", "珠江公园"],
  "multi-publish targets inherit top-level address and can override it per platform"
);

for (const key of ["dyProductUrl", "dy-product-url", "dyProductLinkUrl"]) {
  const httpMultiDyProduct = parseMultiPublishRequest({
    phone: "13800138000",
    file: "./v.mp4",
    title: "标题",
    shortTitle: "商品短题",
    [key]: "https://haohuo.jinritemai.com/item/123",
    platforms: ["dy", "ks"],
  });
  assert.equal(httpMultiDyProduct.ok, true);
  const inheritedDy = httpMultiDyProduct.value.find((item) => item.platform === "抖音");
  assert.equal(
    inheritedDy.publishOptions.link.value,
    "https://haohuo.jinritemai.com/item/123",
    `top-level ${key} is inherited into platforms[]`
  );
  assert.equal(inheritedDy.publishOptions.link.shortTitle, "商品短题");
}

const httpMultiConflict = parseMultiPublishRequest({
  phone: "示例",
  file: "./v.mp4",
  title: "标题",
  shortTitle: "商品短题",
  dyProductUrl: "https://haohuo.jinritemai.com/item/123",
  address: "天河公园",
  platforms: ["ks", "dy"],
});
assert.equal(httpMultiConflict.ok, false);
assert.match(httpMultiConflict.error, /抖音商品挂车/);

const httpMultiDyProductOverride = parseMultiPublishRequest({
  phone: "13800138000",
  file: "./v.mp4",
  title: "标题",
  shortTitle: "商品短题",
  dyProductUrl: "https://haohuo.jinritemai.com/item/123",
  platforms: [
    { platform: "dy", dyProductUrl: "https://haohuo.jinritemai.com/item/456" },
  ],
});
assert.equal(httpMultiDyProductOverride.ok, true);
assert.equal(
  httpMultiDyProductOverride.value[0].publishOptions.link.value,
  "https://haohuo.jinritemai.com/item/456",
  "a target dyProductUrl overrides the shared top-level value"
);

// 同组的旧记录可能只有 phone 与分区，不能把另一个账号的地点带进重发。
{
  const identity = buildSync({
    stdin: {
      contents: 'export * from "./accountIdentity.js"; export { canonicalAccountPartition } from "./accountPartition.js";',
      resolveDir: path.join(root, "src/shared"),
    },
    bundle: true, platform: "node", format: "cjs", write: false,
  });
  const mod = { exports: {} };
  vm.runInNewContext(identity.outputFiles[0].text, { module: mod });
  const method = (file, name) => {
    const source = fs.readFileSync(path.join(root, "src/renderer", file), "utf8")
      .match(/<script>([\s\S]*?)<\/script>/)[1];
    const ast = require("@babel/core").parseSync(source, { configFile: false, babelrc: false });
    const component = ast.program.body.find((n) => n.type === "ExportDefaultDeclaration").declaration;
    const methods = component.properties.find((n) => n.key.name === "methods").value;
    const fn = methods.properties.find((n) => n.key.name === name);
    return vm.runInNewContext(`({${source.slice(fn.start, fn.end)}}).${name}`, { ...mod.exports });
  };
  const local = "components/LocalVideoPublish.vue";
  const a = { id: 1, pt: "抖音", phone: "分组", accountKey: "分组", partition: "persist:分组抖音" };
  const b = { id: 2, pt: "抖音", phone: "分组-乙", accountKey: "乙", partition: "persist:乙抖音" };
  const media = { textType: "local", textOtherName: "样例", selectedFile: "样例.mp4" };
  const recordB = { ...media, ...b, accountKey: undefined, address: "天河公园" };
  const recordA = { ...media, ...a, address: "珠江公园" };
  const legacy = { ...recordA, partition: "", address: "旧地点" };
  const form = {
    republishContext: { records: [recordB] },
    getAllPlatformLeafNodes: () => [a, b],
    findRepublishRecord: method(local, "findRepublishRecord"),
  };
  method(local, "applyRepublishPlatformAddresses").call(form);
  const find = method("views/videoManager/index.vue", "findLocalPublishRecord");
  const receipt = (rows, extra = {}) =>
    find.call({ dataList: { today: [{ showAlltype: rows }] } }, { ...a, ...media, ...extra });
  assert.deepStrictEqual(
    [form.platformAddresses[a.id], form.platformAddresses[b.id], receipt([recordB, recordA]).row.id],
    ["", "天河公园", a.id],
    "同组账号不能互相继承位置或接收对方的发布回执"
  );
  assert.equal(receipt([recordB]), null);
  const current = { ...recordA, publishTaskId: 42 };
  const target = { recordDate: "today", recordId: current.id, taskId: 42 };
  assert.strictEqual(receipt([legacy, current], target).row, current);
  assert.equal(receipt([current], { ...target, taskId: 41 }), null, "旧任务不能用账号回退覆盖新地点");
  assert.equal(receipt([current], { ...target, recordDate: "yesterday" }), null);
  assert.equal(receipt([current], { ...target, recordId: b.id }), null);
  assert.strictEqual(receipt([legacy, recordA]).row, recordA);
  assert.strictEqual(receipt([legacy]).row, legacy);
  const annotated = { ...recordA, partition: "persist:分组-旧备注抖音" };
  assert.strictEqual(receipt([legacy, annotated]).row, annotated);
  assert.equal(receipt([{ ...recordA, scheduledTask: true }]), null);
  form.republishContext.records = [legacy, annotated];
  assert.strictEqual(form.findRepublishRecord(a.pt, a), annotated);
  const key = method(local, "republishTargetKey");
  assert.equal(key(annotated), key(a));
  assert.notEqual(key(annotated), key(b));
  form.republishContext.records = [recordB, legacy];
  assert.strictEqual(form.findRepublishRecord(a.pt, a), legacy);
}

console.log("test-video-location: all assertions passed");

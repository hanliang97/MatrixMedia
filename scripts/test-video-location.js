"use strict";

require("@babel/register")({
  extensions: [".js"], ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("node:assert/strict");
const {
  parseVideoAddress, matchVideoLocation, assertVideoLocationReadback,
} = require("../src/shared/videoLocation");
const { parsePublishArgs, parseMultiPublishRequest } = require("../src/main/cli/parsePublishArgs");
const { selectVideoLocation } = require("../src/main/services/upLoad/selectVideoLocation");
const { getPublishAttemptLimit } = require("../src/shared/xhsPublishPolicy");

const address = "广东省/广州市/天河区|天河公园";
for (const pt of ["抖音", "快手", "视频号"]) {
  assert.equal(getPublishAttemptLimit({ pt, data: { address } }), 1);
  assert.equal(getPublishAttemptLimit({ pt, data: { address: "" } }, 3), 3);
  assert.equal(getPublishAttemptLimit({ pt, textType: "article", data: { address } }), 5);
}
const target = parseVideoAddress(" 广东省 / 广州市 / 天河区 | 天河公园 ");
assert.equal(target.address, address);
const rows = [
  { id: "a", name: "天河公园北门", detail: "广东省广州市天河区" },
  { id: "b", name: "天河公园", detail: "某省某市红星路" },
  { id: "c", name: "天河公园", detail: "广东省 广州市 天河区 黄埔大道" },
];
assert.equal(matchVideoLocation(target, rows).id, "c");
assert.throws(() => matchVideoLocation(parseVideoAddress("天河公园"), rows), /重名/);
assert.throws(() => matchVideoLocation(target, rows.slice(0, 2)), /无精确匹配/);
assert.throws(() => matchVideoLocation(target, [rows[2], { ...rows[2], id: "d" }]), /重名/);
assert.throws(() => matchVideoLocation(target, [{ ...rows[2], detail: "天河区广州市广东省" }]), /无精确/);
assert.throws(() => assertVideoLocationReadback(target, rows[2], rows[1]), /回读/);
assert.throws(() => assertVideoLocationReadback(target, rows[2], null), /回读/);
assert.doesNotThrow(() => assertVideoLocationReadback(target, rows[2], { name: "天河公园" }));


// 行政区不能误命中道路名。删除零宽空格后再归一化组合字符。
assert.throws(() => matchVideoLocation(target, [{ ...rows[2], detail: "广东省广州市越秀区天河区路8号" }]), /无精确匹配/);
assert.throws(() => matchVideoLocation(parseVideoAddress("南京|公园"), [{ name: "公园", detail: "上海市黄浦区南京东路" }]), /无精确匹配/);
assert.throws(() => matchVideoLocation(parseVideoAddress("Café"), [{ name: "Café" }, { name: "Cafe\u200b\u0301" }]), /重名/);

// --address 的 e2e 要求对应的独立诊断行，回执中的文字不能代替位置回读。
{
  const { classify, parseFlags } = require("../e2e/run.js");
  assert.equal(parseFlags([]).timeout, 300);
  assert.equal(parseFlags(["--address", address]).timeout, 600);
  assert.equal(parseFlags(["--timeout", "120", "--address=" + address]).timeout, 120);
  assert.throws(() => parseFlags(["--address", "--yes"]), /地点全名/);
  assert.throws(() => parseFlags(["--address", address, "--address=其他"]), /只能指定一次/);
  const { collectEvidence } = require("../e2e/lib/cli.js");
  const before = "[publish] 快手 提交前位置与指定地点一致";
  const reopened = "[publish] 快手 草稿重开后位置与指定地点一致";
  const receipt = { status: true, resultStatus: "draft", publishMode: "draft", draftVerified: true };
  assert.equal(classify({ r: { code: 0 }, receipt, hasVerifyLogic: true, locationPlatform: "视频号",
    evidence: [before.replace("快手", "视频号")] }), "NEEDS_ATTENTION");
  const verdict = (lines, patch = {}, code = 0) => classify({
    r: { code }, receipt: { ...receipt, ...patch }, hasVerifyLogic: true,
    locationPlatform: "快手", evidence: collectEvidence(lines),
  });
  const dy = (lines) => classify({ r: { code: 0 }, receipt, hasVerifyLogic: true,
    locationPlatform: "抖音", evidence: collectEvidence(lines) });
  assert.equal(dy([before, reopened]), "NEEDS_ATTENTION");
  assert.equal(dy([before.replace("快手", "抖音")]), "NEEDS_ATTENTION");
  assert.equal(dy([before, reopened].map((s) => s.replace("快手", "抖音"))), "PASS_VERIFIED");
  assert.equal(verdict([before, reopened]), "PASS_VERIFIED");
  for (const lines of [[], [before], [reopened], [reopened, before],
    [before, JSON.stringify({ message: reopened })], ["not " + before, reopened]]) {
    assert.equal(verdict(lines), "NEEDS_ATTENTION");
  }
  assert.equal(verdict([before, reopened], { draftVerified: false }), "NEEDS_ATTENTION");
  assert.equal(verdict([before, reopened], { status: false }), "NEEDS_ATTENTION");
  assert.equal(verdict([before, reopened], { publishMode: "publish" }), "UNEXPECTED_PUBLISH");
  assert.equal(verdict([before, reopened], {}, 3), "FAIL");
  assert.equal(verdict([before, reopened], {}, 4), "NEEDS_ATTENTION");
  assert.equal(classify({ r: { code: 0 }, receipt, hasVerifyLogic: true }), "PASS_VERIFIED");
}

const base = ["--phone", "location-test", "-f", "test.mp4", "-t", "测试视频标题", "--draft"];
for (const pt of ["dy", "ks", "sph"]) {
  const argv = [...base, "-p", pt];
  assert.equal(parsePublishArgs(argv).value.address, undefined);
  for (const flags of [["--address", address], ["--address=" + address]]) {
    const result = parsePublishArgs([...argv, ...flags]);
    assert.equal(result.ok, true);
    assert.equal(result.value.address, address);
    assert.equal(result.value.draft, true);
  }
  for (const flags of [
    ["--address"], ["--address="], ["--address", "--draft"], ["--address", "  "],
    ["--address", "|公园"], ["--address", "市|"], ["--address", "市|区|街道"],
    ["--address", "省//区|公园"], ["--address", "不显示位置"], ["--address", "公园\n北门"],
    ["--address", address, "--address=公园"],
  ]) {
    assert.equal(parsePublishArgs([...argv, ...flags]).ok, false, JSON.stringify(flags));
  }
}
assert.equal(parsePublishArgs([...base, "-p", "tt", "--address", address]).ok, false);
const body = { phone: "location-test", file: "test.mp4", title: "测试视频标题", draft: true,
  platforms: [{ platform: "dy" }, { platform: "sph", address: "东湖公园" }], address };
const multi = parseMultiPublishRequest(body);
assert.equal(multi.ok, true);
assert.deepEqual(multi.value.map((v) => v.address), [address, "东湖公园"]);
assert.equal(parseMultiPublishRequest({ ...body, address: {} }).ok, false);
assert.equal(parseMultiPublishRequest({ ...body, platforms: ["dy", "tt"] }).ok, false);
assert.equal(parsePublishArgs(["-p", "dy", "--phone", "group", "--dir", "videos", "--config",
  "batch.xlsx", "--address", address]).value.address, address);

// 桌面端的单视频和目录发布共同走实际 Vue 写入方法，存储替身只记录测试任务。
async function testGuiSchedules() {
  const file = require("node:path").join(__dirname, "../src/renderer/components/LocalVideoPublish.vue");
  const script = require("node:fs").readFileSync(file, "utf8").split("<script>")[1].split("</script>")[0];
  const ast = require("@babel/parser").parse(script, { sourceType: "module" });
  const component = ast.program.body.find(n => n.type === "ExportDefaultDeclaration").declaration;
  const method = component.properties.find(n => n.key?.name === "methods").value.properties
    .find(n => n.key?.name === "writeLocalSchedules");
  const old = { scheduledTask: true, publishStatus: "scheduled", pt: "抖音", partition: "one",
    filePath: "test.mp4", textType: "local", scheduledPublishAt: 1000, address };
  const writes = [];
  const warnings = [];
  let readable = true;
  const write = require("node:vm").runInNewContext("({" + script.slice(method.start, method.end) + "}).writeLocalSchedules", {
    scheduledKey: require("../src/main/services/scheduledDedupe").scheduledKey,
    dataRequest: async req => {
      if (req.type === "get") return { success: readable, data: { yesterday: [old] } };
      writes.push(req.item);
      return { success: true };
    },
  }).bind({ $message: { warning: msg => warnings.push(msg) } });
  const job = (address, partition = "one") => ({ type: "add", item: { ...old, partition, address } });
  assert.equal(await write([job("东湖公园"), job(""), job(address), job(address, "two"), job("东湖公园", "two")]), 4);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].partition, "two");
  assert.equal(old.address, address);
  assert.match(warnings[0], /原任务地点未更改/);
  readable = false;
  assert.equal(await write([job(address, "three")]), 1);
  assert.equal(writes.length, 1);
}

async function testNoTouch() {
  await testGuiSchedules();
  const page = { evaluate() { assert.fail("未指定位置不得操作页面"); } };
  assert.equal(await selectVideoLocation(page, "快手", ""), null);
  assert.equal(await selectVideoLocation(page, "视频号", undefined), null);
  await assert.rejects(selectVideoLocation(page, "抖音", "省|"), (e) => e.noRetry === true);
  console.log("位置匹配、回读、CLI/HTTP/批量、缺省和无效输入测试通过");
}
testNoTouch().catch((err) => { console.error(err); process.exitCode = 1; });

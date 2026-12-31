"use strict";

/**
 * pushData 登记去重合并（changeData add + isSamePushDataRecord）回归测试：
 * 1. 重复登记时内容字段以最后一次为准（coverPath/tags/title 可刷新）
 * 2. 只存在于旧记录的历史字段（videoLink/publishAbnormalCount/needsAttention
 *    等后续 update 写入的结果字段）不被合并清掉
 * 3. newItem 显式带空值（coverPath: ""）照样覆盖旧值
 * 4. id/createTime 保持首次登记值，attemptCount/republishCount 递增
 * 5. 同平台多账号分别保留历史；缺分区的旧记录仍按登录主键匹配
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const Module = require("module");

const root = path.join(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mm-pushdata-dedupe-"));
const docsDir = path.join(tmpRoot, "documents");
const userDataDir = path.join(tmpRoot, "userData");
fs.mkdirSync(docsDir, { recursive: true });

// getDataDir() 走 electron app.getPath("documents")；用假 electron 模块把数据目录指到临时目录
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") {
    return {
      app: {
        getPath: (name) => (name === "documents" ? docsDir : userDataDir),
      },
    };
  }
  return origLoad.call(this, request, ...rest);
};

// 与作品补链测试使用相同的加载方式，确保服务和测试共享任务登记表。
require("@babel/register")({
  extensions: [".js"], ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const { changeData } = require(path.join(root, "src/main/server/utils.js"));

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function baseRecord(overrides = {}) {
  return {
    bookName: "vid",
    textOtherName: "vid",
    textType: "local",
    pt: "抖音",
    selectedFile: "vid.mp4",
    title: "标题一",
    description: "简介",
    tags: "#甲",
    coverPath: "",
    date: today(),
    ...overrides,
  };
}

function readList() {
  const file = path.join(docsDir, "MatrixMedia", "data", "pushData", `${today()}.json`);
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

(async () => {
  // 1. 首次登记
  const add1 = changeData({ fileName: "pushData", type: "add", item: baseRecord() });
  assert.strictEqual(add1.success, true);
  assert.strictEqual(add1.data.length, 1);
  const id = add1.data[0].id;
  const createTime = add1.data[0].createTime;
  assert.strictEqual(add1.data[0].publishAttemptCount, 1);

  // 2. 模拟发布结果回写（update 写入只存在于旧记录的历史字段）
  const upd = changeData({
    fileName: "pushData",
    type: "update",
    item: {
      id,
      date: today(),
      videoLink: "https://www.douyin.com/video/123",
      publishAbnormalCount: 2,
      needsAttention: true,
      publishSuccessCount: 1,
      publishStatus: "success",
    },
  });
  assert.strictEqual(upd.success, true);

  // 3. 同文件重复登记（后补 coverPath、改 tags/title）→ 合并为同一条
  const add2 = changeData({
    fileName: "pushData",
    type: "add",
    item: baseRecord({
      title: "标题二",
      publishTaskId: "before",
      tags: "#乙",
      coverPath: "/tmp/cover_3x4.png",
    }),
  });
  assert.strictEqual(add2.success, true);
  assert.strictEqual(add2.data.length, 1, "重复登记不应新增记录");
  const merged = add2.data[0];

  // 内容字段以最后一次为准
  assert.strictEqual(merged.title, "标题二");
  assert.strictEqual(merged.tags, "#乙");
  assert.strictEqual(merged.coverPath, "/tmp/cover_3x4.png");
  // 历史字段保留（合并基底是 oldItem）
  assert.strictEqual(merged.videoLink, "https://www.douyin.com/video/123");
  assert.strictEqual(merged.publishAbnormalCount, 2);
  assert.strictEqual(merged.needsAttention, true);
  assert.strictEqual(merged.publishSuccessCount, 1);
  // id/createTime 保持首次登记值；计数递增；状态回到发布中
  assert.strictEqual(merged.id, id);
  assert.strictEqual(merged.createTime, createTime);
  assert.strictEqual(merged.publishAttemptCount, 2);
  assert.strictEqual(merged.republishCount, 1);
  assert.strictEqual(merged.publishStatus, "publishing");
  assert.strictEqual(merged.failScreenshot, "");

  // 4. newItem 显式空值照样覆盖（「以最后一次为准」含清空语义）
  const add3 = changeData({
    fileName: "pushData",
    type: "add",
    item: baseRecord({ coverPath: "", publishTaskId: "current" }),
  });
  assert.strictEqual(add3.data.length, 1);
  assert.strictEqual(add3.data[0].coverPath, "");
  // 历史字段仍在
  assert.strictEqual(add3.data[0].videoLink, "https://www.douyin.com/video/123");
  assert.strictEqual(add3.data[0].publishAbnormalCount, 2);
  assert.strictEqual(add3.data[0].publishAttemptCount, 3);

  // 5. 落盘内容与返回一致
  const onDisk = readList();
  assert.strictEqual(onDisk.length, 1);
  assert.strictEqual(onDisk[0].id, id);
  assert.strictEqual(onDisk[0].videoLink, "https://www.douyin.com/video/123");

  // 6. 同一文件发给甲、乙再重发给甲，乙和无账号的老记录都应保持原样。
  function register(overrides) {
    const result = changeData({ fileName: "pushData", type: "add", item: baseRecord(overrides) });
    assert.strictEqual(result.success, true);
    return result.data;
  }
  const a = { partition: "persist:甲抖音", phone: "同组-甲" };
  const b = { partition: "persist:乙抖音", phone: "同组-乙" };
  register({ ...a, id: "a", address: "花城广场" });
  const beforeRetry = register({ ...b, id: "b", address: "越秀公园", videoLink: "https://www.douyin.com/video/456" });
  assert.strictEqual(beforeRetry.length, 3, "同平台多账号应分别登记");
  register({ ...a, phone: "另组-甲", title: "甲重发", address: "" });
  const afterRetry = readList();
  assert.strictEqual(afterRetry.length, 3);
  assert.deepStrictEqual(afterRetry[0], onDisk[0]);
  assert.strictEqual(afterRetry[1].id, "a");
  assert.strictEqual(afterRetry[1].title, "甲重发");
  assert.strictEqual(afterRetry[1].address, "");
  assert.strictEqual(afterRetry[2].address, "越秀公园");
  assert.strictEqual(afterRetry[1].publishAttemptCount, 2);
  assert.deepStrictEqual(afterRetry[2], beforeRetry[2]);

  // 7. 缺少 partition 时，优先使用 accountKey，再兼容历史 phone 前缀。
  register({ id: "legacy", phone: "老号-备注" });
  const migrated = register({ partition: "persist:老号抖音", phone: "老号" });
  assert.strictEqual(migrated.length, 4);
  assert.strictEqual(migrated[3].id, "legacy");
  assert.strictEqual(migrated[3].publishAttemptCount, 2);
  const byKey = register({ accountKey: "乙", phone: "新分组-乙" });
  assert.strictEqual(byKey.length, 4);
  assert.strictEqual(byKey[2].id, "b");
  assert.strictEqual(byKey[2].publishAttemptCount, 2);

  // 带备注的历史分区仍属于甲，不能新建第三个账号或覆盖乙的地点。
  const oldPartition = register({ ...a, partition: "persist:甲-旧备注抖音", address: "新地点" });
  assert.strictEqual(oldPartition.length, 4);
  assert.strictEqual(oldPartition[1].id, "a");
  assert.strictEqual(oldPartition[1].address, "新地点");
  assert.deepStrictEqual(oldPartition[2], byKey[2]);

  // 界面读完旧行后用户又发起重发，写入时也必须核对任务。
  const receipt = taskId => changeData({
    fileName: "pushData", type: "update", expectedPublishTaskId: taskId,
    item: { id, date: today(), publishStatus: "abnormal" },
  });
  assert.equal(receipt("before").success, false);
  assert.equal(readList()[0].publishStatus, "publishing");
  const { trackPublishTask } = require("../src/main/services/publishReconcile.js");
  const release = trackPublishTask({ recordId: id });
  const getRow = () => changeData({ fileName: "pushData", type: "get" }).data[today()][0];
  assert.equal(getRow().publishTaskActive, true);
  assert.equal(readList()[0].publishTaskActive, undefined, "任务活跃标记不得持久化");
  release();
  assert.equal(getRow().publishTaskActive, undefined);
  assert.equal(receipt("current").success, true);
  assert.equal(readList()[0].publishStatus, "abnormal");

  // 同文档不同声明不能共用回执。老记录未写声明，与明确选「无声明」等价。
  const registerArticle = fields => changeData({
    fileName: "pushData", type: "add",
    item: baseRecord({ textType: "article", pt: "知乎", articleFilePath: "文档.docx", ...fields }),
  }).data;
  const start = readList().length;
  const old = registerArticle({})[start];
  const same = registerArticle({ zhihuStatement: "无声明" });
  assert.equal(same.length, start + 1);
  assert.equal(same[start].id, old.id);
  assert.equal(registerArticle({ zhihuStatement: "虚构创作" }).length, start + 2);
  const repeated = registerArticle({ zhihuStatement: "虚构创作" });
  assert.equal(repeated.length, start + 2);
  assert.equal(repeated[start + 1].publishAttemptCount, 2);
  assert.equal(readList()[start].zhihuStatement, "无声明");

  const gzhStart = repeated.length;
  assert.equal(registerArticle({ pt: "公众号" }).length, gzhStart + 1);
  assert.equal(registerArticle({ pt: "公众号", gzhStatement: "含AI生成内容" }).length, gzhStart + 2);
  assert.equal(registerArticle({ pt: "公众号", gzhStatement: "无需声明" }).length, gzhStart + 3);
  assert.equal(registerArticle({ pt: "公众号", gzhStatement: "无需声明" })[gzhStart + 2].publishAttemptCount, 2);
  assert.equal(registerArticle({ pt: "公众号", gzhStatement: "无需声明", gzhMassNotify: false }).length, gzhStart + 3);
  assert.equal(registerArticle({ pt: "公众号", gzhStatement: "无需声明", gzhMassNotify: true }).length, gzhStart + 4);
  // 后续同一篇重发失败或改存草稿，也不应丢失该账号之前的成功记录。
  const first = registerArticle({ pt: "公众号", partition: "persist:新号公众号" }).at(-1);
  const update = (row, fields) => changeData({ fileName: "pushData", type: "update",
    item: { id: row.id, date: today(), ...fields } }).data.find(item => item.id === row.id);
  update(first, { publishMode: "publish", publishStatus: "success" });
  assert.equal(registerArticle({ pt: "公众号", partition: first.partition }).at(-1).gzhPublishedOnce, true);
  assert.equal(update(first, { publishStatus: "failed" }).gzhPublishedOnce, true);
  const draft = registerArticle({ pt: "公众号", partition: "persist:草稿公众号" }).at(-1);
  update(draft, { publishMode: "draft", publishStatus: "draft", publishSuccessCount: 1 });
  assert.equal(update(draft, { publishMode: "publish", publishStatus: "publishing" }).gzhPublishedOnce, undefined);

  console.log("pushdata-dedupe: 全部断言通过");
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    Module._load = origLoad;
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) {}
  });

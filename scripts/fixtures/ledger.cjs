"use strict";
const fs = require("fs");
const path = require("path");
const registry = require("../../src/main/services/dataStats/accountRegistry");

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), { flag: "wx" });
}

// 仅由自动化测试在全新临时实例中创建，业务应用不打包此文件。
module.exports = function seed({ documents, userData }) {
  const root = path.join(userData, "data-stats-ledger");
  const accountFile = path.join(documents, "MatrixMedia/data/account/2026-12-16.json");
  const row = (pt, accountName, accountKey, group = "工作室") =>
    ({ pt, accountKey, group, accountName, phone: group + "-" + accountName });
  const profiles = [
    { ...row("抖音", "造物笔记", "A-1"), homepage: "https://example.org/creator/a" },
    row("DY", "造物笔记", "A1", "设计组"),
    { ...row("抖音", "图纸研究所", "B2"), url: "https://example.org/admin" },
    row("快手", "模型工坊", "A1"), row("快手", "新账号", "C"),
    row("知乎", "材料观察", "D"), { ...row("快手", "停用", "E"), enabled: false },
  ];
  write(accountFile, profiles);
  const ids = [];
  const success = Date.parse("2026-12-16T09:30:00+08:00");
  const info = { scope: "lifetime", complete: true, source: "creator-dashboard" };
  const work = { workId: "same", title: "打印参数与成品对比", publishTime: success - 86400000,
    play: 1260, like: 70, comment: 0, favorite: null, url: "https://example.org/video/test" };
  const snapshots = [
    { plays: 12345, comments: 0, fans: 520, works: [work, { ...work, workId: "second",
      title: "第二次测试", play: 0, comment: 0, url: "file:///example", publishTime: 0 }] },
    { plays: 234, comments: null, fans: 0, works: [{ ...work, title: "专属作品", play: 234 }], partial: true },
    { plays: 890, comments: 32, fans: 156, works: [{ ...work, play: 890, comment: 32 }], failed: true },
  ];
  [profiles[0], profiles[2], profiles[3]].forEach((profile, index) => {
    const { plays, comments, fans, works, partial, failed } = snapshots[index];
    const { accountId } = registry.upsertAccount(root, { ...profile, platform: profile.pt });
    ids.push(accountId);
    const dir = path.join(root, "accounts", accountId);
    write(path.join(dir, "works.json"), { works });
    write(path.join(dir, "daily.json"), { "2026-12-15": { plays: 999 }, "2026-12-16": { fans, plays, comments } });
    write(path.join(dir, "meta.json"), {
      lastSuccessAt: success, lastCollectAt: failed ? success + 9000 : success, lastError: failed ? "mock" : "",
      collection: { paginationComplete: !partial },
      metricMeta: { plays: partial ? { scope: "works-returned", complete: false } : info, comments: info },
    });
  });
  const legacy = path.join(userData, "data-stats", "工作室", "小红书", "daily.json");
  write(legacy, { "2026-12-12": { plays: 999999 } });
  return { root, ids, accountFile, success, legacy };
};

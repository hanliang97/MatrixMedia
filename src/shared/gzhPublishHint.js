"use strict";

const GZH_HINT_TITLE = "发表时可能需要微信扫码";
const GZH_HINT_PATH = "设置与开发 → 安全中心 → 风险操作保护 → 详情 → 群发消息 → 关闭保护";
const GZH_HINT_NOTE = "关闭保护需管理员扫码确认，会降低账号安全性。微信仍可能要求验证。";

// 只认公开发表。草稿和审核中的回执也可能携带成功计数，不能据此关闭首次提醒。
function hasPublishedGzhArticle(row) {
  if (row?.pt !== "公众号" || row.textType !== "article") return false;
  if (row.gzhPublishedOnce === true) return true;
  return row.publishStatus === "success" && row.publishMode !== "draft" && !row.publishToDraft &&
    !row.draftUnverified && !row.publishAbnormal && !row.needsAttention &&
    row.reviewStatus !== "pending" && row.reviewStatus !== "rejected";
}

module.exports = { GZH_HINT_TITLE, GZH_HINT_PATH, GZH_HINT_NOTE, hasPublishedGzhArticle };

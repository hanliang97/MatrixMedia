"use strict";

const GZH_DEFAULT_STATEMENT = "含AI生成内容";
const GZH_MEDIA_STATEMENT = "素材来源官方媒体/网络新闻";
const GZH_STATEMENTS = Object.freeze([
  GZH_DEFAULT_STATEMENT,
  GZH_MEDIA_STATEMENT,
  "内容剧情演绎，仅供娱乐",
  "个人观点，仅供参考",
  "健康医疗分享，仅供参考",
  "投资观点，仅供参考",
  "无需声明",
]);

// 旧记录没有创作来源，不能当作已声明 AI 的文章合并。
function recordGzhStatement(record) {
  if (record.pt !== "公众号") return "";
  return record.gzhStatement ?? record.data?.gzhStatement ?? "";
}

function recordGzhMassNotify(record) {
  return record.pt === "公众号" && (record.gzhMassNotify ?? record.data?.gzhMassNotify) === true;
}

module.exports = { GZH_DEFAULT_STATEMENT, GZH_MEDIA_STATEMENT, GZH_STATEMENTS, recordGzhStatement, recordGzhMassNotify };

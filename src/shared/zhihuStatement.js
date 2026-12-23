"use strict";

// 主进程的记录存储也需要在纯 Node 下加载此模块。
const ZHIHU_DEFAULT_STATEMENT = "无声明";
const ZHIHU_STATEMENTS = Object.freeze([
  "包含剧透",
  "包含医疗建议",
  "虚构创作",
  "包含理财内容",
  "包含 AI 辅助创作 作者对内容负责",
  ZHIHU_DEFAULT_STATEMENT,
]);

function zhihuStatementError(value) {
  return ZHIHU_STATEMENTS.includes(value) ? "" : "知乎创作声明请选择以下一项：" + ZHIHU_STATEMENTS.join("、");
}

// 历史记录存顶层字段，发布回执保留原任务的 data。旧记录按「无声明」匹配。
function recordZhihuStatement(record) {
  if (record.pt !== "知乎") return "";
  return record.zhihuStatement ?? record.data?.zhihuStatement ?? ZHIHU_DEFAULT_STATEMENT;
}

module.exports = { ZHIHU_DEFAULT_STATEMENT, ZHIHU_STATEMENTS, zhihuStatementError, recordZhihuStatement };

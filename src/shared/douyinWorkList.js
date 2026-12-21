"use strict";

// 同一段代码在创作者页面运行。JSON.parse 之后再转 String 已经无法恢复大整数。
// 只处理作品列表中的 ID 字段，保留时间、统计数值及游标的类型。
const DY_WORK_LIST_PARSER = String.raw`
  const parseDouyinWorks = async (response) => {
    const text = await response.text();
    return JSON.parse(text.replace(/("(?:id|aweme_id)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'));
  };
  const douyinWorkId = (item) => {
    const id = item.aweme_id || item.id;
    return typeof id === "string" || Number.isSafeInteger(id) ? String(id) : "";
  };
`;

module.exports = { DY_WORK_LIST_PARSER };

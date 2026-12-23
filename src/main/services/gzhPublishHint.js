import { canonicalAccountPartition } from "../../shared/accountPartition.js";
import { buildAccountPartitionOf, recordAccountKeyOf } from "../../shared/accountIdentity.js";
import { hasPublishedGzhArticle } from "../../shared/gzhPublishHint.js";
import { readWorkRecords } from "../server/utils.js";

// GUI、CLI 和 MCP 共用本机发表历史。按实际登录分区匹配，同名分组不共用提醒状态。
export function publishedGzhPartitions(read = readWorkRecords) {
  const published = new Set();
  try {
    for (const row of read()) {
      if (!hasPublishedGzhArticle(row)) continue;
      if (row.partition) published.add(canonicalAccountPartition(row.partition, "公众号"));
      else if (recordAccountKeyOf(row)) published.add(buildAccountPartitionOf(row, "公众号"));
    }
  } catch (_) {
    // 历史读取失败时仍可提醒和发布。
  }
  return published;
}

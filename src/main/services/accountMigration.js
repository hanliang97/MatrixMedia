"use strict";

import { changeData } from "../server/utils.js";
import { normalizeAccountRecordFields } from "../../shared/accountIdentity.js";

/**
 * 账号记录「分组新模型」一次性迁移。
 *
 * 给存量账号记录补齐 group / accountName / accountKey 三个新字段：
 *   group       = phone "-" 前缀
 *   accountName = phone "-" 后缀（无后缀 = 分组名）
 *   accountKey  = phone "-" 前缀（保证存量登录态 partition 逐字节不变）
 *
 * 统计目录身份迁移交给 dataStats/store.js，在真实账号注册后做唯一匹配复制。
 * 这里不得再按 phone 连字符重命名统计目录，否则可能提前归错历史身份。
 *
 * 每进程只执行一次（幂等：字段已存在时不改写）。在主进程启动、CLI 入口、
 * 内置服务 changeData 入口三处调用，覆盖 GUI / CLI / HTTP 三条链路。
 */

let migrated = false;

/**
 * @returns {{ changed: number, skipped: boolean }}
 */
export function ensureAccountRecordsMigrated() {
  if (migrated) return { changed: 0, skipped: true };
  migrated = true;
  let changed = 0;
  try {
    const result = changeData({
      fileName: "account",
      type: "get",
      item: { page: 1, pageSize: 9999 },
    });
    const data = (result && result.data) || {};
    for (const dateKey of Object.keys(data)) {
      const rows = data[dateKey] || [];
      for (const row of rows) {
        if (!normalizeAccountRecordFields(row)) continue;
        const res = changeData({
          fileName: "account",
          type: "update",
          item: {
            id: row.id,
            date: row.date || dateKey,
            group: row.group,
            accountName: row.accountName,
            accountKey: row.accountKey,
          },
        });
        if (res && res.success !== false) changed += 1;
      }
    }
    if (changed > 0) {
      console.log(`[account-migration] 已为 ${changed} 条账号记录补齐分组新字段`);
    }
  } catch (e) {
    // 迁移失败不阻断启动：所有读取路径对缺新字段的记录都有 phone 前缀回退
    console.warn(
      "[account-migration] 账号记录迁移失败（按历史规则回退运行）:",
      e && e.message
    );
  }
  return { changed, skipped: false };
}

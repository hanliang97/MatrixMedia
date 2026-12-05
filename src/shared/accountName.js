"use strict";

import { recordAccountNameOf } from "./accountIdentity.js";

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 多账号默认名称：平台名-自增序号（如 抖音-1、抖音-2）。
 * 扫描全账号树（所有分组）里该平台已用的「平台-N」序号，取最大值 +1，
 * 避免跨分组撞名触发不必要的「共享登录态」提示；不跳号复用（删了抖音-2
 * 再加还是抖音-3，避免新账号顶替旧账号名下的历史记录归属）。
 *
 * @param {object} accountTree 账号树（{ 分组: { children: [{ meta }] } }）
 * @param {string} pt 平台名（与 meta.pt 一致，如 抖音）
 * @returns {string}
 */
export function nextDefaultAccountName(accountTree, pt) {
  const re = new RegExp(`^${escapeRegExp(pt)}-(\\d+)$`);
  let max = 0;
  for (const groupName of Object.keys(accountTree || {})) {
    const children = (accountTree[groupName] && accountTree[groupName].children) || [];
    for (const child of children) {
      const meta = (child && child.meta) || {};
      if (String(meta.pt || "") !== String(pt)) continue;
      const m = String(recordAccountNameOf(meta) || "").match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `${pt}-${max + 1}`;
}

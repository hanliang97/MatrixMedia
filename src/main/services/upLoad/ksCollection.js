"use strict";

import {
  isCollectionPlaceholder,
  isCollectionReadbackMatched,
  matchCollectionOption,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";

function stop(message) {
  throw Object.assign(new Error(message), { noRetry: true });
}

// 每一步重新定位，避免表单重绘后继续使用失效的节点。只在合集字段和对应的弹层中操作。
function collectionDom(action, expected) {
  const visible = (node) => node && node.getClientRects().length &&
    getComputedStyle(node).visibility === "visible";
  const fields = new Set();
  for (const item of document.querySelectorAll('[class*="form-item"]')) {
    const label = item.querySelector("label");
    if (!label || !visible(label)) continue;
    const name = label.textContent.replace(/\s/g, "").replace(/[:：]$/, "");
    if (!/^(添加|加入|选择|作品|视频)?合集$/.test(name)) continue;
    for (const select of item.querySelectorAll(".ant-select")) {
      if (visible(select)) fields.add(select);
    }
  }
  if (fields.size !== 1) return { error: "无法唯一定位快手合集选择框，请检查账号权限或页面布局" };
  const [field] = fields;
  if (field.matches(".ant-select-disabled, [aria-disabled=true]")) {
    return { error: "快手合集选择框不可用" };
  }
  if (action === "read") {
    const values = [...field.querySelectorAll(".ant-select-selection-item")].filter(visible);
    return { text: values.length === 1 ? values[0].title || values[0].innerText : "" };
  }
  if (action === "open") {
    const trigger = field.querySelector(".ant-select-selector");
    if (!visible(trigger)) return { error: "快手合集入口不可见" };
    if (!field.classList.contains("ant-select-open")) {
      trigger.scrollIntoView({ block: "center" });
      for (const type of ["mousedown", "mouseup", "click"]) {
        trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      }
    }
    return {};
  }
  const input = field.querySelector("[aria-controls], [aria-owns]");
  const id = input && (input.getAttribute("aria-controls") || input.getAttribute("aria-owns"));
  const menus = [...document.querySelectorAll(".ant-select-dropdown")].filter(visible);
  const menu = id ? menus.find((m) => m.contains(document.getElementById(id))) :
    menus.length === 1 && field.classList.contains("ant-select-open") && menus[0];
  if (!menu || menu.querySelector('[aria-busy="true"], .ant-spin-spinning')) return { pending: true };
  const holder = menu.querySelector(".rc-virtual-list-holder");
  if (holder && holder.scrollHeight > holder.clientHeight + 1) {
    return { error: "快手合集列表未完整展示，无法排除同名合集，已中止发布" };
  }
  const rows = [...menu.querySelectorAll(".ant-select-item-option")].filter(visible);
  if (!rows.length && !menu.querySelector(".ant-empty")) return { pending: true };
  const names = rows.map((row) => {
    const content = row.querySelector(".ant-select-item-option-content") || row;
    return (row.title || content.innerText).trim().split(/\r?\n/)[0];
  });
  if (action === "list") return { names };
  if (JSON.stringify(names) !== JSON.stringify(expected.names)) {
    return { error: "快手合集列表已变化，已中止发布" };
  }
  const row = rows[expected.index];
  if (!row || row.matches(".ant-select-item-option-disabled, [aria-disabled=true]")) {
    return { error: "快手目标合集不可选" };
  }
  row.click();
  return {};
}

async function inspect(page, action, expected) {
  const result = await page.evaluate(collectionDom, action, expected);
  if (result.error) stop(result.error);
  return result;
}

export async function verifyKsCollection(page, target) {
  const { text } = await inspect(page, "read");
  if (!isCollectionReadbackMatched(text, target)) stop("快手合集回读不一致，已中止发布");
}

export async function selectKsCollection(page, data = {}) {
  const nested = data.data || {};
  const target = normalizeCollectionName(
    nested.collection || nested.collectionName || data.collection || data.collectionName
  );
  if (!target) return "";
  if (isCollectionPlaceholder(target)) stop("快手合集名称不能为占位文案");
  await inspect(page, "open");
  const deadline = Date.now() + 5000;
  let list = await inspect(page, "list");
  while (list.pending && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    list = await inspect(page, "list");
  }
  if (list.pending) stop("无法读取快手合集列表，已中止发布");
  const match = matchCollectionOption(list.names, target, "快手");
  if (!match.ok) stop(match.error);
  const picked = await inspect(page, "pick", { index: match.match.index, names: list.names });
  if (picked.pending) stop("快手合集列表不可用，已中止发布");
  const until = Date.now() + 2500;
  do {
    const { text } = await inspect(page, "read");
    if (isCollectionReadbackMatched(text, target)) return target;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < until);
  stop("快手合集选择后回读不一致，已中止发布");
}

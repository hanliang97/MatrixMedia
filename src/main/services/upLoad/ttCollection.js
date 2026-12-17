import {
  isCollectionPlaceholder,
  isCollectionReadbackMatched,
  matchCollectionOption,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";
import { pollPageUntil } from "./uploadTimeouts.js";

const FIELD = ".form-item-collection .video-form-item-control";
const MODAL = ".xigua-add-to-series-modal";

export function readRequestedTtCollection(data) {
  const form = data?.data || {};
  return normalizeCollectionName(
    form.collection || form.collectionName || data?.collection || data?.collectionName
  );
}

// 在页面内执行。只操作「添加合集」弹窗，不触碰同页的「创建合集」页签。
// 点击和确认前均核对整份列表，防止加载或重排后沿用旧下标。
function operateDialog(selector, expected, action) {
  const dialog = document.querySelector(selector);
  if (!dialog || !dialog.getClientRects().length) return null;
  const list = dialog.querySelector(".add-to-series-list");
  if (!list || list.querySelector('.byte-spin-loading, [aria-busy="true"]')) {
    return null;
  }

  const options = [...list.querySelectorAll(".m-select-album .byte-radio")];
  const tip = list.querySelector(".tips")?.innerText || "";
  // 列表加载期间也可能有提示语，只有明确的空态才能认定没有合集。
  if (!options.length && !/暂无合集|没有可选合集|暂无数据|无搜索结果/.test(tip)) {
    return null;
  }
  const rows = options.filter(
    el => el.getClientRects().length &&
      getComputedStyle(el).visibility !== "hidden" &&
      !el.matches(".disabled, .byte-radio-disabled, [aria-disabled=true]") &&
      !el.querySelector("input:disabled")
  );
  const names = rows.map(row => {
    const label = row.querySelector(".byte-radio-inner-text") || row;
    const text = label.title || label.querySelector("[title]")?.title || label.innerText;
    return text.trim().split(/\r?\n/)[0];
  });
  if (!expected) return { names };
  if (names.length !== expected.names.length ||
      names.some((name, i) => name !== expected.names[i])) {
    return { changed: true };
  }

  const row = rows[expected.index];
  const checked = row.matches(".byte-radio-checked, [aria-checked=true]") ||
    !!row.querySelector('input:checked, [aria-checked="true"]');
  if (action === "select") {
    if (!checked) row.click();
    return { selected: true };
  }
  const confirm = dialog.querySelector(".add-to-series-action button.byte-btn-primary");
  if (
    !checked || !confirm || !confirm.getClientRects().length ||
    confirm.matches(":disabled, .byte-btn-disabled, [aria-disabled=true]") ||
    confirm.textContent.replace(/\s/g, "") !== "确定"
  ) return null;
  confirm.click();
  return { confirmed: true };
}

async function chooseCollection(page, target) {
  if (isCollectionPlaceholder(target)) throw new Error("请填写头条已有合集的完整名称");
  const opened = await page.evaluate(field => {
    const trigger = document.querySelector(field + " button.popover-btn");
    if (!trigger || !trigger.getClientRects().length ||
        trigger.matches(":disabled, .byte-btn-disabled, [aria-disabled=true]")) return false;
    trigger.click();
    return true;
  }, FIELD);
  if (!opened) throw new Error("头条视频发布页没有可用的「选择合集」入口");

  const { names } = await pollPageUntil(
    page, operateDialog, 10000, 200, "头条合集列表加载超时", { pageArgs: [MODAL] }
  );
  const result = matchCollectionOption(names, target, "头条");
  if (!result.ok) throw new Error(result.error);

  const expected = { names, index: result.match.index };
  const picked = await page.evaluate(operateDialog, MODAL, expected, "select");
  if (!picked?.selected) throw new Error("头条合集列表已变化，已中止选择");
  const confirmed = await pollPageUntil(
    page, operateDialog, 5000, 150, "头条目标合集未选中或无法确认",
    { pageArgs: [MODAL, expected, "confirm"] }
  );
  if (!confirmed.confirmed) throw new Error("头条合集列表已变化，已中止确认");

  // 等弹窗收起，从发布表单独立回读，不能用弹窗中刚点击的单选项代替。
  const readback = await pollPageUntil(
    page,
    (modal, field) => {
      if (document.querySelector(modal)?.getClientRects().length) return null;
      const control = document.querySelector(field);
      if (!control || !control.getClientRects().length) return null;
      const text = control.innerText.trim();
      return { text, title: control.querySelector("[title]")?.title || "" };
    },
    5000, 150, "头条合集选择后回读不一致，已中止提交",
    {
      pageArgs: [MODAL, FIELD],
      acceptResult: value => {
        if (!value || isCollectionPlaceholder(value.text)) return false;
        return isCollectionReadbackMatched(value.title || value.text, target) && value;
      },
    }
  );
  return { field: FIELD, ...readback };
}

export async function selectTtCollection(page, data) {
  const target = readRequestedTtCollection(data);
  if (!target) return null;
  try {
    return await chooseCollection(page, target);
  } catch (error) {
    error.noRetry = true;
    throw error;
  }
}

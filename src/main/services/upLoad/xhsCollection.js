"use strict";

import {
  isCollectionReadbackMatched,
  matchCollectionOption,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";
import { WAIT_SELECTOR_APPEAR_MS, pollPageUntil } from "./uploadTimeouts.js";

function createNoRetryError(message) {
  const err = new Error(message);
  err.noRetry = true;
  return err;
}

export function readRequestedXhsCollection(data) {
  const d = (data && data.data) || {};
  return normalizeCollectionName(
    d.collection ||
      d.collectionName ||
      (data && data.collection) ||
      (data && data.collectionName) ||
      ""
  );
}

/**
 * 小红书视频发布「加入合集」选择与回读校验（fail-closed）：
 * - 未传 collection 时跳过，保持原有发布行为。
 * - 传了 collection 但账号无合集 / 未找到 / 同名歧义 / 回读不一致时，立即抛出 noRetry 错误中止发布。
 */
export async function selectXhsCollection(page, data) {
  const targetName = readRequestedXhsCollection(data);
  if (!targetName) return;

  console.log("[xhs-collection] 准备选择视频合集:", targetName);

  await page
    .waitForSelector(".collection-plugin-wrapper", {
      visible: true,
      timeout: WAIT_SELECTOR_APPEAR_MS,
    })
    .catch(() => {
      throw createNoRetryError(
        `小红书视频发布页未出现「加入合集」组件，无法选择合集「${targetName}」`
      );
    });

  const initial = await page.evaluate(() => {
    const w = document.querySelector(".collection-plugin-wrapper");
    if (!w) return null;
    w.scrollIntoView({ block: "center", inline: "center" });
    const chosen = w.querySelector(".collection-plugin-choose .collection-name");
    const trigger = w.querySelector(
      ".collection-plugin-button, .collection-plugin-choose"
    );
    const createOnly = w.querySelector(".collection-plugin-create");
    const r = trigger ? trigger.getBoundingClientRect() : null;
    return {
      chosenText: chosen ? String(chosen.textContent || "").trim() : "",
      hasTrigger: Boolean(trigger && r && r.width > 0 && r.height > 0),
      triggerPoint: r
        ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
        : null,
      createOnly: Boolean(createOnly) && !trigger,
    };
  });

  if (!initial) {
    throw createNoRetryError(
      `小红书视频发布页未找到「加入合集」容器，无法选择合集「${targetName}」`
    );
  }

  if (
    initial.chosenText &&
    isCollectionReadbackMatched(initial.chosenText, targetName)
  ) {
    console.log("[xhs-collection] 合集已处于目标选中态:", initial.chosenText);
    return;
  }

  if (initial.createOnly || !initial.hasTrigger || !initial.triggerPoint) {
    throw createNoRetryError(
      `小红书当前账号暂无可选合集（目标合集：「${targetName}」），请先在小红书创作者平台创建合集后再提交`
    );
  }

  await page.mouse.click(initial.triggerPoint.x, initial.triggerPoint.y);
  await pollPageUntil(
    page,
    () =>
      Boolean(
        document.querySelector(
          ".collection-plugin-popover .collection-plugin-popover-content"
        )
      ),
    8000,
    300,
    "等待小红书合集下拉列表展开超时"
  );
  await page.waitForTimeout(300);

  const options = await page.evaluate(() => {
    const root = document.querySelector(
      ".collection-plugin-popover .collection-plugin-popover-content"
    );
    if (!root) return [];
    const items = Array.from(root.querySelectorAll(".item"));
    return items.map((el, index) => {
      const labelEl = el.querySelector(".item-label") || el;
      const r = el.getBoundingClientRect();
      return {
        index,
        text: String(labelEl.textContent || "").trim(),
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        visible: r.width > 0 && r.height > 0,
      };
    });
  });

  const matched = matchCollectionOption(options, targetName, "小红书");
  if (!matched.ok) {
    // 关闭弹窗，避免后续失败截图遮挡主表单
    await page.keyboard.press("Escape").catch(() => {});
    throw createNoRetryError(matched.error);
  }

  const pick = matched.match;
  if (!pick.x || !pick.y) {
    throw createNoRetryError(`未能定位目标合集选项坐标: ${pick.text}`);
  }
  await page.mouse.click(pick.x, pick.y);
  await page.waitForTimeout(700);

  const readback = await page.evaluate(() => {
    const el = document.querySelector(
      ".collection-plugin-wrapper .collection-plugin-choose .collection-name"
    );
    return el ? String(el.textContent || "").trim() : "";
  });

  if (!isCollectionReadbackMatched(readback, targetName)) {
    throw createNoRetryError(
      `小红书合集选择后回读不一致（期望「${targetName}」，实际「${readback || "未选中"}」），为避免选错已中止发布`
    );
  }

  console.log(`[xhs-collection] 已选择合集并回读确认: ${readback}`);
}

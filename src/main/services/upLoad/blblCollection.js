"use strict";

import {
  isCollectionPlaceholder,
  isCollectionReadbackMatched,
  matchCollectionOption,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";
import { isPageClosedError, pollPageUntil } from "./uploadTimeouts.js";

const SEASON = ".video-season .season-select";
const LIST = `${SEASON} .season-list`;
const ROW = `${LIST} .season-item`;

// 投稿页每次加载 50 个选项，滚动到底后才请求下一页。不能只检查第一页的重名。
const PAGE_SIZE = 50;

async function loadAllOptions(page) {
  await page.waitForSelector(ROW, { visible: true, timeout: 6000 }).catch((err) => {
    if (isPageClosedError(err)) throw err;
    throw new Error("哔哩哔哩未加载到可选合集，请先检查账号是否已有视频合集");
  });
  for (let i = 0; i < 20; i++) {
    const names = await page.$$eval(ROW, (rows) =>
      rows.map((row) => row.querySelector(".season-item-title")?.textContent || "")
    );
    if (!names.length || names.some((name) => !normalizeCollectionName(name))) {
      throw new Error("哔哩哔哩合集列表未完整加载");
    }
    if (names.length % PAGE_SIZE !== 0) return names;

    // 只等待网页自身的翻页响应，不单独发请求。翻页失败时不能确认名称唯一。
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname.endsWith("/web/seasons"),
        { timeout: 8000 }
      ),
      page.$eval(LIST, (list) => { list.scrollTop = list.scrollHeight; }),
    ]);
    const body = await response.json();
    const added = body?.data?.seasons;
    if (body?.code !== 0 || !Array.isArray(added)) {
      throw new Error("哔哩哔哩合集列表翻页失败，无法确认名称唯一");
    }
    if (!added.length) return names;
    await pollPageUntil(
      page,
      (selector, size) => document.querySelectorAll(selector).length === size,
      5000, 200, "哔哩哔哩合集列表翻页后未同步",
      { pageArgs: [ROW, names.length + added.length] }
    );
  }
  throw new Error("哔哩哔哩合集列表过长，无法确认名称唯一");
}

async function openBlblCollection(page) {
  const state = await page.evaluate((selector) => {
    const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    const roots = Array.from(document.querySelectorAll(selector)).filter(visible);
    if (roots.length > 1) return "multiple";
    if (!roots.length) {
      if (Array.from(document.querySelectorAll(".video-season-tip")).some(visible)) {
        return "unavailable";
      }
      const more = Array.from(document.querySelectorAll(".title > .label")).find(
        (el) => visible(el) && /^更多设置/.test(el.textContent.trim()) && el.querySelector(".icon.pull")
      );
      if (more) more.click();
      return more ? "expanded" : "missing";
    }
    const trigger = roots[0].querySelector(".season-enter");
    if (!trigger || !visible(trigger) || trigger.matches(".disabled, [aria-disabled=true]")) {
      return "disabled";
    }
    if (!roots[0].querySelector(".season-list")) trigger.click();
    return "open";
  }, SEASON);
  if (state === "multiple") throw new Error("哔哩哔哩存在多个合集选择框，无法确定当前稿件");
  if (state === "disabled") throw new Error("哔哩哔哩当前稿件不可选择合集");
  if (state === "unavailable") throw new Error("哔哩哔哩账号尚未开通视频合集功能");
  return state === "open";
}

export async function selectBlblVideoCollection(page, requestedName) {
  if (requestedName == null || !String(requestedName).trim()) return;
  const target = normalizeCollectionName(requestedName);
  try {
    if (!target || isCollectionPlaceholder(target)) throw new Error("请填写哔哩哔哩已有合集的完整名称");
    if (!(await openBlblCollection(page))) {
      await page.waitForSelector(SEASON, { visible: true, timeout: 4000 }).catch((err) => {
        if (isPageClosedError(err)) throw err;
        throw new Error("哔哩哔哩未出现「加入合集」，请检查账号权限和稿件类型");
      });
      if (!(await openBlblCollection(page))) throw new Error("无法打开哔哩哔哩合集选择框");
    }

    const names = await loadAllOptions(page);
    const result = matchCollectionOption(names.map(normalizeCollectionName), target, "哔哩哔哩");
    if (!result.ok) throw new Error(result.error);

    // 在同一个页面任务中检查列表快照并点击，防止异步重排后仍按旧序号选错。
    const picked = await page.$$eval(ROW, (rows, expected, index) => {
      if (rows.length !== expected.length || rows.some((row, i) =>
        row.querySelector(".season-item-title")?.textContent !== expected[i]
      )) return false;
      const row = rows[index];
      if (!row || !row.getClientRects().length || row.matches(".disabled, [aria-disabled=true]")) return false;
      // B 站再次点击当前合集会取消选择，应只收起下拉列表。
      if (row.classList.contains("season-item-active")) {
        const trigger = row.closest(".season-select")?.querySelector(".season-enter");
        if (!trigger) return false;
        trigger.click();
      } else {
        row.click();
      }
      return true;
    }, names, result.match.index);
    if (!picked) throw new Error("哔哩哔哩合集列表已变化或选项不可用，已中止提交");

    await pollPageUntil(
      page,
      (selector) => {
        const selected = Array.from(document.querySelectorAll(selector)).filter(
          (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden"
        );
        if (selected.length !== 1 || selected[0].closest(".season-select").querySelector(".season-list")) return "";
        return selected[0].textContent;
      },
      4000, 200, "哔哩哔哩合集回读不一致，请核对选中项及分组设置",
      {
        pageArgs: [`${SEASON} .season-enter-text-name`],
        acceptResult: (name) => typeof name === "string" && isCollectionReadbackMatched(normalizeCollectionName(name), target),
      }
    );
    console.log("[blbl] 已核对选中的视频合集");
  } catch (err) {
    if (isPageClosedError(err)) throw err;
    err.noRetry = true;
    throw err;
  }
}

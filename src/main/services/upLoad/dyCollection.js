"use strict";

import {
  isCollectionReadbackMatched,
  matchCollectionOption,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";

function createNoRetryError(message) {
  const err = new Error(message);
  err.noRetry = true;
  return err;
}

async function locateCollectionControls(page) {
  return page.evaluate(function () {
    var root =
      document.querySelector('[class*="mix-sel-wrap"]') ||
      document.querySelector('[class*="sel-area"]') ||
      null;

    if (!root) {
      var spans = Array.prototype.slice.call(
        document.querySelectorAll("span, div, label")
      );
      for (var i = 0; i < spans.length; i++) {
        var txt = String(spans[i].innerText || "").replace(/\s+/g, " ").trim();
        if (txt === "添加合集") {
          var p = spans[i].parentElement;
          for (var depth = 0; depth < 6 && p; depth++) {
            var r = p.getBoundingClientRect();
            if (p.querySelectorAll(".semi-select").length > 0 && r.width <= 900) {
              root = p;
              break;
            }
            p = p.parentElement;
          }
          if (root) break;
        }
      }
    }

    if (!root) return null;

    var selects = Array.prototype.slice
      .call(root.querySelectorAll(".semi-select"))
      .filter(function (el) {
        var s = window.getComputedStyle(el);
        var r = el.getBoundingClientRect();
        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
      });
    if (selects.length === 0) return null;

    function describeSelect(el) {
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      var r = el.getBoundingClientRect();
      return {
        text: String(el.innerText || "").trim(),
        cls: String(el.className || ""),
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      };
    }

    var typeEl = null;
    var collectionEl = null;
    for (var j = 0; j < selects.length; j++) {
      var cls = String(selects[j].className || "");
      if (cls.indexOf("select-mix-type") !== -1) typeEl = selects[j];
      if (cls.indexOf("select-collection") !== -1) collectionEl = selects[j];
    }

    if (!collectionEl) {
      if (selects.length >= 2) {
        if (!typeEl) typeEl = selects[0];
        collectionEl = selects[1];
      } else {
        var singleText = String(selects[0].innerText || "").trim();
        if (/合集/.test(singleText)) {
          collectionEl = selects[0];
        }
      }
    }

    return {
      typeSelect: describeSelect(typeEl),
      collectionSelect: describeSelect(collectionEl),
    };
  });
}

async function readVisibleDropdownOptions(page) {
  return page.evaluate(function () {
    var lists = Array.prototype.slice.call(
      document.querySelectorAll('.semi-select-option-list, [role="listbox"], .semi-popover-content')
    );
    var activeList = null;
    for (var i = lists.length - 1; i >= 0; i--) {
      var s = window.getComputedStyle(lists[i]);
      var r = lists[i].getBoundingClientRect();
      if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
        continue;
      }
      if (lists[i].querySelectorAll('.semi-select-option, [role="option"]').length > 0) {
        activeList = lists[i];
        break;
      }
    }
    if (!activeList) return null;

    var opts = Array.prototype.slice.call(
      activeList.querySelectorAll('.semi-select-option, [role="option"]')
    );
    var items = [];
    for (var j = 0; j < opts.length; j++) {
      var os = window.getComputedStyle(opts[j]);
      var or = opts[j].getBoundingClientRect();
      if (os.display === "none" || os.visibility === "hidden" || or.width <= 0 || or.height <= 0) {
        continue;
      }
      items.push({
        index: j,
        text: String(opts[j].innerText || opts[j].textContent || "").trim(),
        x: Math.round(or.left + or.width / 2),
        y: Math.round(or.top + or.height / 2),
      });
    }
    return {
      scrollTop: activeList.scrollTop || 0,
      scrollHeight: activeList.scrollHeight || 0,
      clientHeight: activeList.clientHeight || 0,
      items: items,
    };
  });
}

async function waitForDropdownOpen(page, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const dump = await readVisibleDropdownOptions(page);
    if (dump && dump.items && dump.items.length > 0) {
      return dump;
    }
    await page.waitForTimeout(150);
  }
  return null;
}

async function collectAllDropdownOptions(page, initialDump) {
  const collected = [];
  // 区分两种「同名」（#119/#169）：
  //   a) 同一行因滚动加载在不同屏重复出现 → 同一个合集，只算一条
  //   b) 同一屏里并排两条同名 → 两个不同合集，都要保留，交给 matchCollectionOption 判歧义
  // 所以不能按名称全局去重（会把 b 抹成一条 → 误选第一条），
  // 也不能按名称累加（会把 a 当成两条同名 → 误报歧义）。
  // 做法：每屏内单独统计该文本出现次数；同屏第 2 次及以后视为真同名照收，
  //       本屏第 1 次且历史已收过则视为滚动重见，跳过。
  const collectedTimes = new Map(); // 规范化文本 → 已收集的条数

  const pushDump = (dump) => {
    if (!dump || !Array.isArray(dump.items)) return;
    const seenInThisScreen = new Map(); // 本屏内每个文本出现次数
    for (const item of dump.items) {
      const norm = normalizeCollectionName(item.text);
      if (!norm) continue;
      const timesHere = (seenInThisScreen.get(norm) || 0) + 1;
      seenInThisScreen.set(norm, timesHere);

      if (timesHere > 1) {
        // 同一屏内第 2 次出现 → 真的是另一个同名合集，照收
        collectedTimes.set(norm, (collectedTimes.get(norm) || 0) + 1);
        collected.push({ index: collected.length, text: item.text });
        continue;
      }
      // 本屏第 1 次出现：历史已收过 → 滚动重见，跳过
      if (collectedTimes.has(norm)) continue;
      collectedTimes.set(norm, 1);
      collected.push({ index: collected.length, text: item.text });
    }
  };

  pushDump(initialDump);
  if (!initialDump || initialDump.scrollHeight <= initialDump.clientHeight + 4) {
    return collected;
  }

  for (let step = 0; step < 15; step++) {
    const stepped = await page.evaluate(function () {
      var lists = Array.prototype.slice.call(
        document.querySelectorAll('.semi-select-option-list, [role="listbox"], .semi-popover-content')
      );
      for (var i = lists.length - 1; i >= 0; i--) {
        var s = window.getComputedStyle(lists[i]);
        var r = lists[i].getBoundingClientRect();
        if (s.display === "none" || s.visibility === "hidden" || r.width <= 0 || r.height <= 0) {
          continue;
        }
        if (lists[i].querySelectorAll('.semi-select-option, [role="option"]').length > 0) {
          var prev = lists[i].scrollTop;
          var next = Math.min(prev + Math.max(120, Math.floor(lists[i].clientHeight * 0.75)), lists[i].scrollHeight);
          lists[i].scrollTop = next;
          return lists[i].scrollTop !== prev;
        }
      }
      return false;
    });
    if (!stepped) break;
    await page.waitForTimeout(150);
    pushDump(await readVisibleDropdownOptions(page));
  }

  await page.evaluate(function () {
    var lists = Array.prototype.slice.call(
      document.querySelectorAll('.semi-select-option-list, [role="listbox"], .semi-popover-content')
    );
    for (var i = lists.length - 1; i >= 0; i--) {
      if (lists[i].querySelectorAll('.semi-select-option, [role="option"]').length > 0) {
        lists[i].scrollTop = 0;
        break;
      }
    }
  });
  await page.waitForTimeout(120);
  return collected;
}

async function clickMatchedDropdownOption(page, targetRawText) {
  const targetNorm = normalizeCollectionName(targetRawText);
  for (let step = 0; step <= 15; step++) {
    const pos = await page.evaluate(function (expectedNorm) {
      var lists = Array.prototype.slice.call(
        document.querySelectorAll('.semi-select-option-list, [role="listbox"], .semi-popover-content')
      );
      var activeList = null;
      for (var i = lists.length - 1; i >= 0; i--) {
        var s = window.getComputedStyle(lists[i]);
        var r = lists[i].getBoundingClientRect();
        if (s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0) {
          if (lists[i].querySelectorAll('.semi-select-option, [role="option"]').length > 0) {
            activeList = lists[i];
            break;
          }
        }
      }
      if (!activeList) return null;
      var opts = Array.prototype.slice.call(
        activeList.querySelectorAll('.semi-select-option, [role="option"]')
      );
      for (var j = 0; j < opts.length; j++) {
        var raw = String(opts[j].innerText || opts[j].textContent || "")
          .replace(/[\u200b-\u200d\ufeff]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (raw === expectedNorm) {
          opts[j].scrollIntoView({ block: "nearest", inline: "nearest" });
          var or = opts[j].getBoundingClientRect();
          if (or.width > 0 && or.height > 0) {
            return {
              x: Math.round(or.left + or.width / 2),
              y: Math.round(or.top + or.height / 2),
            };
          }
        }
      }
      var prev = activeList.scrollTop;
      activeList.scrollTop = prev + Math.max(120, Math.floor(activeList.clientHeight * 0.75));
      return activeList.scrollTop !== prev ? { scrolled: true } : { ended: true };
    }, targetNorm);

    if (pos && pos.x != null) {
      await page.mouse.click(pos.x, pos.y);
      return true;
    }
    if (!pos || pos.ended || !pos.scrolled) break;
    await page.waitForTimeout(150);
  }
  return false;
}

export async function selectDyVideoCollection(page, rawCollectionName) {
  const target = normalizeCollectionName(rawCollectionName);
  if (!target) return null;

  let controls = await locateCollectionControls(page);
  if (!controls || !controls.collectionSelect) {
    throw createNoRetryError("未找到抖音「添加合集」选择入口，已中止发布");
  }

  if (
    controls.typeSelect &&
    normalizeCollectionName(controls.typeSelect.text) !== "合集"
  ) {
    await page.mouse.click(controls.typeSelect.x, controls.typeSelect.y);
    const typeDump = await waitForDropdownOpen(page, 2500);
    const hasMixType =
      typeDump &&
      typeDump.items.some((item) => normalizeCollectionName(item.text) === "合集");
    if (!hasMixType || !(await clickMatchedDropdownOption(page, "合集"))) {
      await page.keyboard.press("Escape").catch(function () {});
      throw createNoRetryError("未能在抖音合集类型下拉中选择「合集」，已中止发布");
    }
    await page.waitForTimeout(400);
    controls = await locateCollectionControls(page);
    if (!controls || !controls.collectionSelect) {
      throw createNoRetryError("切换抖音合集类型后未找到合集下拉框，已中止发布");
    }
  }

  if (isCollectionReadbackMatched(controls.collectionSelect.text, target)) {
    console.log(`[dy] 合集已处于目标选中状态: ${target}`);
    return { collection: target, alreadySelected: true };
  }

  await page.mouse.click(
    controls.collectionSelect.x,
    controls.collectionSelect.y
  );
  const initialDump = await waitForDropdownOpen(page, 4000);
  if (!initialDump) {
    throw new Error("打开抖音「请选择合集」下拉列表超时，已中止发布");
  }

  const allOptions = await collectAllDropdownOptions(page, initialDump);
  const matchRes = matchCollectionOption(allOptions, target, "抖音");
  if (!matchRes.ok) {
    await page.keyboard.press("Escape").catch(function () {});
    throw createNoRetryError(matchRes.error);
  }

  const clicked = await clickMatchedDropdownOption(page, matchRes.match.text);
  if (!clicked) {
    await page.keyboard.press("Escape").catch(function () {});
    throw new Error(`未能在抖音合集下拉中点击目标合集「${target}」，已中止发布`);
  }

  let actualText = "";
  const verifyDeadline = Date.now() + 3000;
  while (Date.now() < verifyDeadline) {
    await page.waitForTimeout(200);
    const afterCtrl = await locateCollectionControls(page);
    actualText =
      afterCtrl && afterCtrl.collectionSelect
        ? afterCtrl.collectionSelect.text
        : "";
    if (isCollectionReadbackMatched(actualText, target)) {
      console.log(`[dy] 已选择并校验合集: ${target}`);
      return { collection: target, matchedText: matchRes.match.text };
    }
  }

  throw createNoRetryError(
    `抖音合集回读校验未通过（期望「${target}」，实际「${actualText || "空"}」），已中止发布`
  );
}

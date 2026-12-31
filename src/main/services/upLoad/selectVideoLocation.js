"use strict";

import {
  assertVideoLocationReadback,
  matchVideoLocation,
  parseVideoAddress,
} from "../../../shared/videoLocation.js";
import { videoLocationInPage } from "./videoLocationDom.js";

function stopLocation(platform, cause) {
  const error = new Error(platform + "位置设置失败：" + cause.message);
  error.noRetry = true;
  return error;
}

// 快手的虚拟列表按滚动位置挂载。逐屏收集，要求相邻屏有相同的重叠行。
// 不以名称/地址去重，同名同址的两个选项也必须判为重名。
async function collectKsRows(run, pause, first) {
  const seen = new Map();
  const stop = () => { throw new Error("地点列表不完整或已变化，已中止提交"); };
  const read = async (top) => {
    if (top != null) {
      if (!await run("scroll", { top })) stop();
      await pause(180);
    }
    const frame = await run("frame");
    if (!frame?.rows?.length) stop();
    return frame;
  };
  let frame = await read(null);
  if (JSON.stringify(frame.rows) !== first) stop();
  if (!frame.offsets) return null;
  if (frame.top > 0) frame = await read(0);
  let end = 0;
  for (let page = 0; page < 40; page++) {
    if (!frame.offsets || frame.height <= 0) stop();
    let overlap = false;
    for (const [index, [top, height]] of frame.offsets.entries()) {
      const row = frame.rows[index];
      if (height < 1 || top < 0 || top > end + 1) stop();
      const previous = seen.get(top);
      if (previous) {
        if (JSON.stringify(previous.row) !== JSON.stringify(row)) stop();
        overlap = true;
      } else {
        if (top < end - 1) stop();
        seen.set(top, { row, top });
      }
      end = Math.max(end, top + height);
    }
    if (page && !overlap) stop();
    if (end >= frame.total - 1 && frame.top + frame.height >= frame.total - 1) {
      const items = Array.from(seen.values());
      return {
        rows: items.map((item) => item.row),
        async locate(index) {
          const item = items[index];
          const current = await read(item.top);
          const slot = current.offsets?.findIndex(([top]) => top === item.top);
          if (!(slot >= 0) || JSON.stringify(current.rows[slot]) !== JSON.stringify(item.row)) stop();
          return { rows: JSON.stringify(current.rows), index: slot };
        },
      };
    }
    const next = await read(frame.top + Math.max(1, Math.floor(frame.height * 0.75)));
    if (next.top <= frame.top) stop();
    frame = next;
  }
  stop();
}

// 返回提交前复核函数，防止后续填表动作清空已选位置；每次只读取当前账号的候选。
export async function selectVideoLocation(page, platform, address, timeout = 8000, onPick) {
  if (address == null || address === "") return null;
  try {
    const target = parseVideoAddress(address, platform);
    const run = (step, expected) =>
      page.evaluate(videoLocationInPage, { platform, step, target, expected });
    const wait = async (read, message, limit = timeout) => {
      const end = Date.now() + limit;
      do {
        const result = await read();
        if (result) return result;
        await page.waitForTimeout(200);
      } while (Date.now() < end);
      throw new Error(message);
    };
    let action = await wait(() => run("open"), "找不到位置入口");
    if (action === "region") {
      for (let level = 0; level <= 4 && action === "region"; level++) {
        action = await wait(() => run("region", { level }), "找不到可选地区", timeout * 3);
      }
      if (action === "region") throw new Error("无法唯一确定地区");
      await wait(() => run("detail"), "详细地址输入框不可用");
    }
    let mode = await wait(() => run("search"), "找不到地点搜索框");
    if (mode === "changed") {
      await page.waitForTimeout(350);
      mode = await wait(() => run("search", { domestic: true }), "无法确认国内位置检索");
    }

    if (mode?.nearby) {
      // 视频号需要浏览器键盘输入才能触发检索，直接赋 value 只会清空附近列表。
      await page.keyboard.type(target.name, { delay: 65 });
      await run("typed");
    }

    // 等防抖和异步列表稳定，避免误选搜索前缓存的「附近」第一行。
    await page.waitForTimeout(550);
    const baseline = mode?.domestic || mode?.nearby ? mode : undefined;
    let snapshot;
    let changedAt;
    const initialRows = await wait(async () => {
      const items = await run("list", baseline);
      const key = JSON.stringify(items);
      if (key !== snapshot) {
        snapshot = key;
        changedAt = Date.now();
      }
      return items && Date.now() - changedAt >= 600 ? items : null;
    }, "未查到可核对的地点候选，已中止提交");
    const full = platform === "快手" ? await collectKsRows(run, (ms) => page.waitForTimeout(ms), snapshot) : null;
    const rows = full ? full.rows : initialRows;
    const selected = matchVideoLocation(target, rows);
    const index = rows.indexOf(selected);
    const match = full ? await full.locate(index) : { rows: snapshot, index };
    onPick?.();
    if (!await run("pick", baseline ? Object.assign({}, baseline, match) : match)) {
      throw new Error("地点搜索框或候选已变化，已中止提交");
    }

    const check = (actual) => assertVideoLocationReadback(target, selected, actual);
    check(await wait(() => run("read"), "未回读到已选位置，已中止提交"));
    return async (restored = false) => {
      try {
        check(restored ? await wait(() => run("read"), "未能恢复已选位置") : await run("read"));
        console.log("[publish] " + platform + (restored ? " 草稿重开后位置与指定地点一致" : " 提交前位置与指定地点一致"));
      } catch (error) {
        throw stopLocation(platform, error);
      }
    };
  } catch (error) {
    throw stopLocation(platform, error);
  }
}

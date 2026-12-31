"use strict";

import { session } from "electron";
import { canonicalAccountPartition } from "../../../shared/accountPartition.js";
import { readCreatorLogin } from "../creatorLoginProbe.js";
import { isDouyinLoginErrorPage } from "../douyinLoginPage.js";
import ptConfig from "../../config/ptConfig";

export const CREATOR_ORIGIN = "https://creator.douyin.com";

/**
 * 把任意历史形态的抖音 partition 规整为标准 persist:<账号"-"前缀>抖音。
 * 旧实现 split("-")[0] 会把平台后缀一起截掉（persist:测试-2抖音 → persist:测试），
 * 登录与发布/查询落到两个分区；规则详见 shared/accountPartition.js。
 */
export function normalizeDouyinPartition(partition) {
  return canonicalAccountPartition(partition, "抖音");
}

export async function hasDouyinSession(partition) {
  const part = normalizeDouyinPartition(partition);
  const ses = session.fromPartition(part);
  const cookies = await ses.cookies.get({ url: CREATOR_ORIGIN });
  return cookies.some(c => c.name === "passport_assist_user" && c.value);
}

// 两种 CLI 窗口都必须看到可用的创作者后台。残留的 Cookie 不能让轮询直接报成功。
export function pollDouyinLogin(page, hasCookie, finish) {
  let previous;
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      let state = null;
      if (await page.evaluate(isDouyinLoginErrorPage)) state = "blocked";
      else if (await hasCookie() && await page.evaluate(readCreatorLogin, "抖音", ptConfig.抖音.index) === true) {
        state = "valid";
      }
      if (state && previous === state) {
        if (state === "valid") {
          finish(0, { clearTerminal: true, log: "抖音登录成功，创作者后台已验证。" });
        } else {
          finish(3, { clearTerminal: true, log: "抖音页面暂时无法打开，请在矩媒「媒体平台管理」中选择该账号，点击「重置登录环境」后重新登录。" });
        }
      }
      previous = state;
    } catch (_) {
      // 登录跳转时旧页面的执行上下文可能已经销毁。
      previous = null;
    } finally {
      running = false;
    }
  }, 2000);
}

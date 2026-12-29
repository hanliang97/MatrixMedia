"use strict";

// 快手“继续编辑”重建表单时会把地点清空。只观察投稿页自己的自动保存与重新加载，
// 不点击续编，不发额外接口请求，不记录文案、请求体、视频或地点编号。
// 快手富文本按行保存 div，编辑器 innerText 对应换行。只认行容器和换行，
// 不把普通的 <文字>、任意标签或属性从用户文案中抹掉。
const clean = (value) => String(value ?? "")
  .replace(/<\/?(?:div|p)>|<br\s*\/?>/gi, "\n")
  .replace(/[\s\u200b-\u200d\ufeff]/g, "");
const key = (value) => {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
  const token = typeof value === "string" ? value.trim() : "";
  return /^(?!0+$|null$|undefined$)[A-Za-z0-9_-]+$/i.test(token) ? token : "";
};

export function observeKsLocationDraft(page, expectedText, {
  timeoutMs = 30000, settleMs = 10500, sleepMs = 250,
} = {}) {
  let phase = "idle";
  let newest = 0;
  let current, confirmed;
  let invalidated = false;
  const caption = clean(expectedText);
  const observe = async (response) => {
    if (phase !== "save" && phase !== "read") return;
    try {
      const target = new URL(response.url());
      if (target.origin !== "https://cp.kuaishou.com") return;
      const parts = /^\/rest\/cp\/works\/v[23]\/video\/pc\/(publishInfo\/snapshot\/save|snapshot\/info)$/.exec(target.pathname);
      if (!parts) return;
      const save = parts[1].endsWith("/save");
      if (save && confirmed) invalidated = true;
      if (save !== (phase === "save")) return;

      // 按响应抵达的顺序失效旧结果，防止异步 JSON 解析乱序复活旧位置。
      const seq = ++newest;
      current = null;
      if (!response.ok()) return;
      const payload = await response.json();
      if (seq !== newest || payload?.result !== 1) return;
      let record = payload.data;
      if (save) {
        const form = (response.request().postData() || "").trim();
        record = form.startsWith("{") ? JSON.parse(form) : Object.fromEntries(new URLSearchParams(form));
      }
      const file = key(record?.fileId);
      const place = key(record?.poiId);
      if (!save && confirmed && ((file && file !== confirmed.file) || (place && place !== confirmed.place))) {
        invalidated = true;
      }
      if (file && (place || (!save && (record.poiId === 0 || record.poiId === "0"))) &&
          caption && clean(record?.caption) === caption) {
        current = { file, place, time: Date.now() };
      }
    } catch (_) { /* 无法解析或页面离开，不能作为保存证据 */ }
  };
  page.on("response", observe);
  const until = async (test) => {
    const end = Date.now() + timeoutMs;
    do {
      if (test()) return true;
      await page.waitForTimeout(sleepMs);
    } while (Date.now() < end);
    return test();
  };
  const uncertain = (evidence) => ({ outcome: "unverified", evidence });
  return {
    arm() {
      if (phase === "idle") phase = "save";
    },
    async ready() {
      if (phase !== "save" || invalidated) return false;
      const settled = await until(() => !!current && Date.now() - current.time >= settleMs);
      if (!settled || !current || invalidated) return false;
      confirmed = current;
      return true;
    },
    async verify() {
      const original = confirmed;
      if (phase !== "save" || !original || invalidated || current !== original) {
        return uncertain("快手没有完成带地点的自动保存");
      }
      phase = "read";
      newest++;
      current = null;
      try {
        // 地点有时晚于视频和文案同步。仅本次视频的地点仍为空时，有限次重开投稿页。
        // 不点“继续编辑”、不重新上传，遇到其他视频或另一地点立即停。
        for (const delay of [0, 30000, 65000, 75000]) {
          if (delay) await page.waitForTimeout(Math.min(delay, timeoutMs * 3));
          if (invalidated) break;
          newest++;
          current = null;
          await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
          const stable = await until(() => !!current && Date.now() - current.time >= Math.min(750, settleMs));
          if (!stable || !current || invalidated || original.file !== current.file) break;
          if (!current.place) {
            console.log("[publish] 快手本次草稿的地点尚未同步，仅复查已保存草稿");
            continue;
          }
          if (original.place !== current.place) break;
          console.log("[publish] 快手 草稿重开后位置与指定地点一致");
          return { outcome: "verified", evidence: "投稿页重新读取的草稿与保存时视频、完整文案、地点编号相符" };
        }
        return uncertain("未能核对快手草稿的文案、视频和地点编号");
      } catch (_) {
        return uncertain("快手未能重新读取已保存的草稿");
      } finally {
        phase = "done";
      }
    },
    dispose() {
      phase = "done";
      newest++;
      current = confirmed = null;
      page.removeListener("response", observe);
    },
  };
}

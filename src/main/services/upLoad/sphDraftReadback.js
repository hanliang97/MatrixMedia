"use strict";

// 在视频号助手自己的草稿箱中核对。所有信息只用于当前会话，不输出文案、账号或平台链接。
export function inspectSphDraftInPage(action, caption) {
  if (location.origin !== "https://channels.weixin.qq.com") return null;
  const root = document.querySelector("wujie-app.wujie_iframe")?.shadowRoot;
  if (!root) return null;
  const visible = (el) => el?.isConnected && el.getClientRects().length &&
    !el.closest('[hidden],[aria-hidden="true"]') && getComputedStyle(el).visibility === "visible";
  const text = (el) => String(el?.innerText || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
  const shown = (scope, sel) => Array.from(scope.querySelectorAll(sel)).filter(visible);
  if (action === "snapshot") {
    if (location.pathname !== "/platform/post/create") return null;
    const content = shown(root, ".post-desc-box .input-editor");
    const selected = shown(root, ".post-position-wrap .place .location-name");
    const preview = shown(root, ".media-full-screen-wrap .feed-extra .position");
    const video = shown(root, "video").filter((v) => v.duration > 0 && Number.isFinite(v.duration));
    if (content.length !== 1 || !text(content[0]) || selected.length !== 1 || !text(selected[0]) ||
        preview.length !== 1 || text(preview[0]) !== text(selected[0]) || video.length !== 1) return null;
    return { caption: text(content[0]), place: text(selected[0]), seconds: video[0].duration };
  }
  if (location.pathname !== "/platform/post/draftListManager" ||
      !shown(root, ".post-list-header").length || shown(root, ".post-list .loading-wrap").length) return null;
  const rows = shown(root, ".post-draft-item");
  if (!rows.length && !shown(root, ".post-list").some((list) => /(?:暂无|尚无|没有)(?:任何|相关|保存的)?草稿|^暂无数据$/.test(text(list)))) return null;
  const cards = rows.filter((item) => text(item.querySelector(".post-title")) === caption);
  if (action === "count") return cards.length;
  if (action !== "edit" || cards.length !== 1) return false;
  // 编辑与删除同为无字图标，只认当前卡片中工具提示明确为“编辑”的一项。
  const edit = shown(cards[0], ".opr .opr-item").filter((el) =>
    el.querySelector(".weui-desktop-tooltip")?.textContent.trim() === "编辑" &&
    !el.querySelector('[class*="delete"]') && !/删除|发表|发布/.test(el.textContent));
  if (edit.length !== 1) return false;
  edit[0].click();
  return true;
}

// 点击前先排除同文案旧稿，保存后只读打开新出现的唯一匹配项。回读失败不重传。
export async function checkSphLocationDraft(page, openList, save) {
  const uncertain = () => ({ outcome: "unverified", evidence: "未能在视频号草稿箱核对本次视频、文案和位置，请人工确认" });
  const snapshot = (tab) => tab.evaluate(inspectSphDraftInPage, "snapshot");
  const wait = async (tab, check) => {
    for (let i = 0; i < 36; i++) {
      const value = await check();
      if (value != null) return value;
      await tab.waitForTimeout(350);
    }
    return null;
  };
  // 表头先出现，列表异步挂载。保存前必须连续读到无旧稿，提交后等待新卡片同步。
  const count = (tab, caption, expected) => {
    let stable = 0;
    return wait(tab, async () => {
      const n = await tab.evaluate(inspectSphDraftInPage, "count", caption);
      if (n > expected) return n;
      stable = n === expected ? stable + 1 : 0;
      return stable >= 3 ? n : null;
    });
  };
  let before;
  try {
    before = await snapshot(page);
    if (before && await count(await openList(), before.caption, 0) !== 0) before = null;
  } catch (_) { before = null; }
  const result = await save();
  if (result.outcome === "failed") return result;
  if (!before) return uncertain();
  try {
    const list = await openList();
    if (await count(list, before.caption, 1) !== 1 ||
      !await list.evaluate(inspectSphDraftInPage, "edit", before.caption)) return uncertain();
    const current = await wait(list, () => snapshot(list));
    if (!current || Math.abs(Math.round(before.seconds * 1000) - Math.round(current.seconds * 1000)) > 100 || before.caption !== current.caption ||
        before.place !== current.place) return uncertain();
    console.log("[publish] 视频号 草稿重开后位置与指定地点一致");
    return { outcome: "verified", evidence: "视频号草稿箱新记录的文案、视频时长、表单及预览位置一致" };
  } catch (_) { return uncertain(); }
}

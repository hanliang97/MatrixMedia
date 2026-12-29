import { selectVideoLocation } from "./selectVideoLocation.js";
import path from "path";
import fs from "fs";
import { BrowserWindow } from "electron";
import pie from "puppeteer-in-electron";
import { markNativeScheduleSubmitting } from "../nativeScheduleGuard.js";
import { normalizeCoverForUpload } from "../coverCompat.js";
import { DY_WORK_LIST_PARSER } from "../../../shared/douyinWorkList.js";
import { matchesVideoTitle } from "../../../shared/workStatsMatch.js";
import { resolveVideoLinkOption } from "../../../shared/videoLink.js";
import { attachDyProductLink } from "./dyProductLink.js";
import { selectDyVideoCollection } from "./dyCollection.js";
import { normalizeCollectionName } from "../../../shared/videoCollection.js";
import { pickDyCoverSlotCandidate } from "./dyCoverSlot.js";
import { resolveDyCreativeStatementLabel } from "../../../shared/creativeStatement.js";
import { isPlatformLoginUrl } from "../../../shared/platformPageState.js";
import {
  readPageText,
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
  replyNativeScheduleOutcome,
} from "./publishOutcome.js";
import {
  prepareDyNativeSchedule,
  assertDyNativeSchedule,
  verifyDyNativeScheduled,
  readDyWorkList,
} from "./dyNativeSchedule.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  WAIT_UPLOAD_PROCESSING_MS,
  pollPageUntil,
  isPageClosedError,
} from "./uploadTimeouts.js";
import {
  PLATFORM_TITLE_LIMITS,
  buildPlatformVideoText,
  countCodePoints,
  normalizeVideoTags,
  sliceCodePoints,
  validatePlatformTitle,
} from "../../../shared/videoMetadata.js";
import {
  head,
  matchesHead,
  normalizeForCompare,
  replaceAllText,
} from "./textReadback.js";

async function dismissDyGuideModals(page) {
  const closed = await page.evaluate(() => {
    const norm = (t) => String(t).replace(/\s+/g, "").trim();
    let n = 0;
    for (const b of document.querySelectorAll("button, [role='button']")) {
      const r = b.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || b.disabled) continue;
      const t = norm(b.textContent);
      if (t === "我知道了" || t === "知道了") {
        b.click();
        n++;
      }
    }
    return n;
  });
  if (closed > 0) {
    console.log(`[dy] 已关闭 ${closed} 个引导弹窗`);
    await page.waitForTimeout(600);
  }
  return closed;
}

/**
 * 上传自定义竖封面（3:4）。流程经 DOM 探针实证（2026-10）：
 * 点「选择封面」槽位 → 封面弹窗(.dy-creator-content-modal-wrap) → 点「上传封面」→
 * 文件注入「点击上传文件或拖拽文件到这里」拖拽区的 input（页面同时存在多个 image
 * input：商品封面/AI参考图等，必须按容器文案定位，选错会把图喂给 AI 参考图功能）→
 * 「完成」→ 可能弹「设置横封面获更多流量」引导，点「暂不设置」（横封面会基于竖封面
 * 自动生成）→ 校验槽位文案变为「编辑封面」。
 */
async function readDyCoverSlotSrcs(page) {
  return page.evaluate(() => {
    const srcs = [];
    for (const e of document.querySelectorAll('[class*="cover"],[class*="Cover"]')) {
      const r = e.getBoundingClientRect();
      if (r.width < 50 || r.height < 50 || r.width > 450) continue;
      const img = e.querySelector("img");
      if (img && img.src) srcs.push(img.src);
    }
    return srcs;
  });
}

async function uploadDyCoverInOpenModal(page, imagePath, label) {
  await page.waitForSelector(".dy-creator-content-modal-wrap", {
    visible: true,
    timeout: 15000,
  });
  await page.waitForTimeout(1500);

  const panelClicked = await page.evaluate(() => {
    const norm = (t) => String(t).replace(/\s+/g, "").trim();
    const modal =
      [...document.querySelectorAll(".dy-creator-content-modal-wrap")].find(
        (m) => m.getBoundingClientRect().width > 0
      ) || document;
    const cands = [
      ...modal.querySelectorAll(
        "button,[role='button'],div,span,[class*='tab'],[class*='upload']"
      ),
    ].filter((e) => {
      const r = e.getBoundingClientRect();
      const t = norm(e.textContent);
      return r.width > 0 && (t === "上传封面" || t === "+上传封面");
    });
    const exact =
      cands.find((e) => norm(e.textContent) === "上传封面") || cands[0];
    if (!exact) return false;
    exact.click();
    return true;
  });
  if (!panelClicked) throw new Error(`${label}弹窗内未找到「上传封面」入口`);
  await page.waitForTimeout(1500);

  const inputHandle = await page.evaluateHandle(() => {
    const visibleModal = [
      ...document.querySelectorAll(".dy-creator-content-modal-wrap"),
    ].find((m) => m.getBoundingClientRect().width > 0);
    const scope = visibleModal || document;
    const inputs = [...scope.querySelectorAll("input[type=file]")].filter((i) =>
      /image/.test(i.accept || "")
    );
    for (const inp of inputs) {
      let a = inp;
      let text = "";
      for (let k = 0; k < 6 && a; k++) {
        a = a.parentElement;
        if (a) text = (a.textContent || "").replace(/\s+/g, " ");
        if (text.includes("拖拽文件到这里")) return inp;
      }
    }
    return inputs[0] || null;
  });
  const inputEl = inputHandle.asElement();
  if (!inputEl) throw new Error(`未找到${label}上传拖拽区的 file input`);
  await inputEl.uploadFile(path.resolve(imagePath));
  console.log(`[dy] ${label}文件已注入上传区:`, imagePath);

  await page.waitForTimeout(4000);
  const done = await page.evaluate(() => {
    const norm = (t) => String(t).replace(/\s+/g, "").trim();
    const modal = [
      ...document.querySelectorAll(".dy-creator-content-modal-wrap"),
    ].find((m) => m.getBoundingClientRect().width > 0);
    if (!modal) return false;
    const b = [...modal.querySelectorAll("button,[role='button']")].find(
      (x) =>
        x.getBoundingClientRect().width > 0 &&
        !x.disabled &&
        norm(x.textContent) === "完成"
    );
    if (!b) return false;
    b.click();
    return true;
  });
  if (!done) throw new Error(`${label}弹窗内未找到「完成」按钮`);
  await page.waitForTimeout(2500);
}

async function scrollDyCoverAreaIntoView(page) {
  const res = await page.evaluate(() => {
    const norm = (t) => String(t || "").replace(/\s+/g, "").trim();
    const ACTION_RE =
      /^(?:选择封面|编辑封面|修改封面|更换封面|设置竖封面|选择竖封面|上传竖封面|设置横封面|选择横封面|上传横封面|添加横封面|编辑横封面)$/;
    const LABEL_RE = /^(?:设置封面|封面设置|视频封面|竖封面|横封面)$/;
    const NOISE_RE =
      /(?:双封面缺失|封面缺失|建议同时设置|增加作品的流量|发文助手|快速检测|检测中|AI智能推荐|智能推荐封面|好封面能帮作品提升吸引力|查看封面展示页面)/;

    let anchor = null;
    let by = "";
    for (const el of document.querySelectorAll("div,span,button,label,p,h3,h4")) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const t = norm(el.innerText || el.textContent || "");
      if (!t || NOISE_RE.test(t)) continue;
      if (ACTION_RE.test(t)) {
        anchor = el;
        by = `action:${t}`;
        break;
      }
      if (!anchor && LABEL_RE.test(t)) {
        anchor = el;
        by = `label:${t}`;
      }
    }

    if (anchor) {
      const r = anchor.getBoundingClientRect();
      const inView = r.top >= 40 && r.bottom <= window.innerHeight - 40;
      if (!inView) {
        anchor.scrollIntoView({ block: "center", inline: "nearest" });
        return { scrolled: true, by };
      }
      return { scrolled: false, by };
    }

    // 兜底：若页面仍处于底部（如刚点完「保存权限-不允许」），把主滚动容器和窗口滚回顶部
    let resetCount = 0;
    for (const el of document.querySelectorAll("div,main,section")) {
      if (el.scrollTop > 0 && el.clientHeight >= 300) {
        el.scrollTop = 0;
        resetCount++;
      }
    }
    const winScrolled = window.scrollY > 0;
    if (winScrolled) window.scrollTo(0, 0);
    return { scrolled: resetCount > 0 || winScrolled, by: "fallback-top" };
  });

  if (res && res.scrolled) {
    console.log("[dy] 已将封面区域滚入视口:", JSON.stringify(res));
    await page.waitForTimeout(350);
  }
  return res;
}

async function clickDyCoverSlot(page, kind, excludeCenter = null) {
  await scrollDyCoverAreaIntoView(page);

  const collectCandidates = async () =>
    page.evaluate(() => {
      const norm = (t) => String(t || "").replace(/\s+/g, "").trim();
      const NOISE_RE =
        /(?:双封面缺失|封面缺失|建议同时设置|增加作品的流量|发文助手|快速检测|检测中|AI智能推荐|智能推荐封面|好封面能帮作品提升吸引力|查看封面展示页面)/;
      const localContextOf = (el) => {
        let a = el;
        let best = norm(el.textContent || "");
        for (let k = 0; k < 4 && a && a.parentElement; k++) {
          a = a.parentElement;
          const t = norm(a.textContent || "");
          // 碰到同时包含竖封面与横封面的共享外框即立刻止步，不再向上污染
          if (t.includes("竖封面") && t.includes("横封面")) break;
          if (t.length <= 80) best = t;
        }
        return best;
      };
      const isInsideAssistantPanel = (el) => {
        let a = el;
        for (let k = 0; k < 6 && a; k++) {
          const t = norm(a.textContent || "");
          // 到达包含双封面槽位的共享外框即止步，避免同排右侧的 AI 推荐区误伤真实封面槽位
          if (t.includes("竖封面") && t.includes("横封面")) return false;
          if (t.length <= 200 && t.includes("发文助手")) return true;
          if (
            t.length <= 120 &&
            !t.includes("竖封面") &&
            !t.includes("横封面") &&
            (t.includes("AI智能推荐") || t.includes("好封面能帮作品提升吸引力"))
          ) {
            return true;
          }
          a = a.parentElement;
        }
        return false;
      };

      const TEXT_RE =
        /^(?:选择封面|编辑封面|修改封面|更换封面|设置竖封面|选择竖封面|上传竖封面|设置横封面|选择横封面|上传横封面|添加横封面|编辑横封面)$/;
      const found = new Set();
      const list = [];

      const pushEl = (el, isCoverBox) => {
        if (!el || found.has(el)) return;
        const r = el.getBoundingClientRect();
        if (r.width < 30 || r.height < 20 || r.width > 460 || r.height > 460) return;
        if (
          r.bottom < 0 ||
          r.right < 0 ||
          r.top > window.innerHeight ||
          r.left > window.innerWidth
        ) {
          return;
        }
        const txt = norm(el.innerText || el.textContent || "");
        const ctx = localContextOf(el);
        if (NOISE_RE.test(txt) || NOISE_RE.test(ctx) || isInsideAssistantPanel(el)) {
          return;
        }
        found.add(el);
        const id = list.length;
        el.setAttribute("data-mm-cover-cand", String(id));
        list.push({
          id,
          text: txt,
          localCtx: ctx,
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height),
          hasImg: Boolean(el.querySelector && el.querySelector("img")),
          isCoverBox,
        });
      };

      // 清理旧标记
      for (const old of document.querySelectorAll("[data-mm-cover-cand]")) {
        old.removeAttribute("data-mm-cover-cand");
      }

      // 1) 明确的封面操作按钮/文本入口
      for (const el of document.querySelectorAll("div,span,button")) {
        const t = norm(el.innerText || el.textContent || "");
        if (t && TEXT_RE.test(t)) {
          pushEl(el, false);
        }
      }

      // 2) 封面槽位容器盒（带 img 或 3:4 / 4:3 明显封面盒比例），解决自动生成预览后文案隐藏问题
      for (const el of document.querySelectorAll('[class*="cover" i]')) {
        const r = el.getBoundingClientRect();
        if (r.width < 55 || r.height < 55 || r.width > 420 || r.height > 420) continue;
        const ratio = r.height > 0 ? r.width / r.height : 1;
        if (ratio > 2.2 || ratio < 0.4) continue;
        const hasImg = Boolean(el.querySelector("img"));
        const txt = norm(el.innerText || el.textContent || "");
        if (!hasImg && txt.length > 20) continue;
        const ctx = localContextOf(el);
        if (hasImg || ctx.includes("竖封面") || ctx.includes("横封面") || ctx.includes("封面")) {
          pushEl(el, true);
        }
      }

      return list;
    });

  // 滚回封面区或大视频刚上传完时，封面槽位可能延迟 1~3s 挂载；短暂轮询等待就绪
  const maxPollMs = kind === "portrait" ? 8000 : 1500;
  const deadline = Date.now() + maxPollMs;
  let rawCandidates = [];
  let pick = null;
  while (true) {
    rawCandidates = await collectCandidates();
    pick = pickDyCoverSlotCandidate(rawCandidates, kind, excludeCenter);
    if (pick || Date.now() >= deadline) break;
    await page.waitForTimeout(500);
    await scrollDyCoverAreaIntoView(page);
  }
  if (!pick) {
    return { ok: false, count: rawCandidates.length };
  }

  // 先 hover 到目标槽位中心，唤醒可能存在的 hover 浮层按钮（如「编辑封面 / 修改封面」）
  try {
    await page.mouse.move(pick.cx, pick.cy);
    await page.waitForTimeout(250);
  } catch (_) {}

  const clicked = await page.evaluate((targetId, cx, cy) => {
    const norm = (t) => String(t || "").replace(/\s+/g, "").trim();
    const el = document.querySelector(`[data-mm-cover-cand="${targetId}"]`);
    if (el) {
      // 若槽位内部 hover 后出现了明确的按钮（编辑封面/选择封面/修改封面），优先点该按钮
      const innerBtn = [...el.querySelectorAll("button,[role='button'],span,div")].find((x) => {
        const r = x.getBoundingClientRect();
        const t = norm(x.innerText || x.textContent || "");
        return (
          r.width > 20 &&
          r.height > 16 &&
          /^(?:选择封面|编辑封面|修改封面|更换封面|设置横封面|设置竖封面)$/.test(t)
        );
      });
      (innerBtn || el).click();
      return true;
    }
    const atPt = document.elementFromPoint(cx, cy);
    if (atPt) {
      atPt.click();
      return true;
    }
    return false;
  }, pick.id, pick.cx, pick.cy);

  // 若 DOM .click() 未能唤起封面弹窗（例如 hover 浮层位于兄弟节点上），补一次真实坐标点击
  if (clicked) {
    const modalOpened = await page
      .waitForSelector(".dy-creator-content-modal-wrap", {
        visible: true,
        timeout: 1800,
      })
      .then(() => true)
      .catch(() => false);
    if (!modalOpened) {
      try {
        await page.mouse.move(pick.cx, pick.cy);
        await page.waitForTimeout(250);
        await page.mouse.click(pick.cx, pick.cy);
      } catch (_) {}
    }
  }

  return {
    ok: Boolean(clicked),
    slotCount: pick.slotCount,
    matchedBy: pick.matchedBy,
    text: pick.txt,
    rect: { x: pick.x, y: pick.y, w: pick.width, h: pick.height, ratio: pick.ratio },
    center: { x: pick.cx, y: pick.cy },
  };
}

async function uploadDyCustomCover(page, coverPath, horizontalCoverPath = "") {
  const hasPortrait = Boolean(coverPath && String(coverPath).trim());
  const hasHorizontal = Boolean(
    horizontalCoverPath && String(horizontalCoverPath).trim()
  );

  let horizontalModalOpened = false;
  let portraitCenter = null;

  // 先把封面区域滚回视口（刚点完底部的「保存权限-不允许」后页面通常停在底部）
  await scrollDyCoverAreaIntoView(page);

  if (hasPortrait) {
    if (!fs.existsSync(coverPath)) {
      throw new Error(`封面文件不存在: ${coverPath}`);
    }
    // 封面归一：非 3:4 源图居中裁切成 1080×1440 jpg（失败回退原图，不阻断发布）
    coverPath = await normalizeCoverForUpload(coverPath);

    const slotSrcsBefore = await readDyCoverSlotSrcs(page);
    const opened = await clickDyCoverSlot(page, "portrait");
    if (!opened.ok) throw new Error("未找到「选择封面」入口（视频可能未就绪）");
    portraitCenter = opened.center || null;
    console.log("[dy] 已点击竖版封面槽位:", JSON.stringify(opened));

    await uploadDyCoverInOpenModal(page, coverPath, "竖版封面");

    // 关掉「设置横封面获更多流量」引导弹窗（点「暂不设置」）。
    // 实测（2026-11）：该引导弹窗本身带 .dy-creator-content-modal-wrap，点击弹窗里的「设置横封面」
    // 并不会直接拉起横封面编辑弹窗（而是关闭引导弹窗、导致旧弹窗退场瞬间误判已打开）。
    // 统一先关闭引导弹窗、校验竖封面落定，再通过 clickDyCoverSlot("horizontal", portraitCenter) 显式打开横封面槽位。
    await page.evaluate(() => {
      const norm = (t) => String(t).replace(/\s+/g, "").trim();
      const b = [...document.querySelectorAll("button,[role='button']")].find(
        (x) =>
          x.getBoundingClientRect().width > 0 && norm(x.textContent) === "暂不设置"
      );
      if (b) b.click();
    });
    await page.waitForTimeout(1500);

    if (!horizontalModalOpened) {
      await page
        .waitForFunction(
          (prevSrcs) => {
            for (const e of document.querySelectorAll('[class*="cover"],[class*="Cover"]')) {
              const r = e.getBoundingClientRect();
              if (r.width < 50 || r.height < 50 || r.width > 450) continue;
              const img = e.querySelector("img");
              if (!img || !img.src) continue;
              if (/douyin/.test(img.src) && !prevSrcs.includes(img.src)) return true;
            }
            return false;
          },
          { timeout: 20000 },
          slotSrcsBefore
        )
        .catch(() => {
          throw new Error(
            `抖音竖版封面设置后槽位图片未变化（设置前 src: ${JSON.stringify(
              slotSrcsBefore.map((s) => s.slice(0, 80))
            )}）`
          );
        });
      console.log("[dy] 自定义竖版封面已设置并校验通过（槽位 src 变化且为抖音 CDN 图）");
    }
  }

  if (hasHorizontal) {
    if (!fs.existsSync(horizontalCoverPath)) {
      throw new Error(`横版封面文件不存在: ${horizontalCoverPath}`);
    }
    const slotSrcsBeforeH = await readDyCoverSlotSrcs(page);
    if (!horizontalModalOpened) {
      // 显式排除竖版封面坐标 portraitCenter，杜绝横版封面覆写到第一个竖版槽位
      const openedH = await clickDyCoverSlot(page, "horizontal", portraitCenter);
      if (!openedH.ok) {
        console.warn("[dy] 未找到独立的横版封面槽位，跳过横版封面设置:", JSON.stringify(openedH));
      } else {
        console.log("[dy] 已点击横版封面槽位:", JSON.stringify(openedH));
        horizontalModalOpened = true;
      }
    }
    if (horizontalModalOpened) {
      await uploadDyCoverInOpenModal(page, horizontalCoverPath, "横版封面");
      // 关掉可能残留的提示弹窗
      await page.evaluate(() => {
        const norm = (t) => String(t).replace(/\s+/g, "").trim();
        const b = [...document.querySelectorAll("button,[role='button']")].find(
          (x) =>
            x.getBoundingClientRect().width > 0 && norm(x.textContent) === "暂不设置"
        );
        if (b) b.click();
      });
      await page.waitForTimeout(1500);
      await page
        .waitForFunction(
          (prevSrcs) => {
            for (const e of document.querySelectorAll('[class*="cover"],[class*="Cover"]')) {
              const r = e.getBoundingClientRect();
              if (r.width < 50 || r.height < 50 || r.width > 450) continue;
              const img = e.querySelector("img");
              if (!img || !img.src) continue;
              if (/douyin/.test(img.src) && !prevSrcs.includes(img.src)) return true;
            }
            return false;
          },
          { timeout: 20000 },
          slotSrcsBeforeH
        )
        .then(() => {
          console.log("[dy] 自定义横版封面已设置并校验通过（槽位 src 变化且为抖音 CDN 图）");
        })
        .catch(() => {
          console.warn("[dy] 横版封面校验超时（可能与竖封面共槽或仍在同步），继续发布");
        });
    }
  }

  // 抖音把封面写入编辑态（暂存/恢复用）是异步落定的，固定等待 25s 落定
  await page.waitForTimeout(25000);
  console.log("[dy] 封面落定等待完成（25s）");
}

async function selectDyCreativeStatement(page, data) {
  const value = data.data && data.data.creativeStatement;
  console.log("[dy] creativeStatement 值 =", value);
  // 注意：「无标注」对应抖音「无需添加自主声明」，也必须主动点选，不能跳过
  const label = resolveDyCreativeStatementLabel(value);
  console.log("[dy] 准备选择自主声明:", label);

  const opened = await page.evaluate(() => {
    const norm = (t) => String(t).replace(/\s+/g, "").trim();
    const keywords = ["请选择自主声明", "添加自主声明", "自主声明"];
    const isSelectText = (el) => {
      const cls = el.className;
      if (typeof cls !== "string") return false;
      return cls.split(/\s+/).some((c) => c.startsWith("selectText-"));
    };
    for (const el of document.querySelectorAll("[class]")) {
      if (!isSelectText(el)) continue;
      const text = norm(el.textContent);
      if (!keywords.some((k) => text.includes(norm(k)))) continue;
      el.click();
      return true;
    }
    for (const el of document.querySelectorAll(
      "span, div, label, [role='button'], .semi-select"
    )) {
      const text = norm(el.textContent);
      if (!keywords.some((k) => text.includes(norm(k)))) continue;
      if (text.length > 24) continue;
      el.click();
      return true;
    }
    return false;
  });
  if (!opened) {
    const e = new Error(
      "未找到抖音「请选择自主声明」入口（确定性失败：页面上无此入口元素，无需重试）"
    );
    e.dyDeterministic = true;
    throw e;
  }

  // 等待弹窗及选项出现；超时 = 下拉未真正打开，属确定性失败
  try {
    await page.waitForSelector(".semi-modal-body .semi-radio-addon", {
      visible: true,
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
  } catch (_waitErr) {
    const modalOpen = await page
      .evaluate(() => Boolean(document.querySelector(".semi-modal-body")))
      .catch(() => false);
    const e = new Error(
      modalOpen
        ? `抖音自主声明弹窗已出现但选项未加载（期望选项：${label}，确定性失败，不重试）`
        : `抖音自主声明下拉/弹窗未打开（期望选项：${label}，确定性失败，不重试）`
    );
    e.dyDeterministic = true;
    throw e;
  }

  const picked = await page.evaluate((text) => {
    const modal = document.querySelector(".semi-modal-body");
    if (!modal) return false;
    for (const addon of modal.querySelectorAll(".semi-radio-addon")) {
      if (addon.textContent.trim() !== text) continue;
      const labelEl = addon.closest("label.semi-radio");
      if (labelEl) {
        labelEl.click();
        return true;
      }
    }
    return false;
  }, label);

  if (!picked) {
    const e = new Error(
      `抖音自主声明弹窗中无目标选项「${label}」（确定性失败：弹窗里没有此选项文案，无需重试）`
    );
    e.dyDeterministic = true;
    throw e;
  }
  await page.waitForTimeout(400);

  // 点击弹窗里的「确认」按钮提交声明
  const confirmed = await page.evaluate(() => {
    const modal = document.querySelector(".semi-modal-body");
    const root = modal ? modal.closest(".semi-modal") || modal : document;
    const btn = root.querySelector(".semi-button.semi-button-primary");
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });
  if (!confirmed) {
    throw new Error("未找到抖音自主声明确认按钮");
  }
  console.log("[dy] 已点击声明确认按钮");
  await page.waitForTimeout(400);
}

async function selectDyCreativeStatementWithRetry(page, data, maxMs = 60000) {
  // 确定性失败（入口不存在、弹窗未打开、选项不在弹窗里）不重试，直接抛出。
  // 只有瞬时失败（页面仍在加载导致弹窗短暂不可得）才有限重试，最多 3 次。
  const MAX_TRANSIENT_RETRIES = 3;
  const RETRY_INTERVAL_MS = 2000;
  let attempt = 0;
  let lastErr = null;
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      await selectDyCreativeStatement(page, data);
      return;
    } catch (e) {
      if (e.dyDeterministic) {
        // 确定性失败：立即上抛，不再重试
        throw e;
      }
      lastErr = e;
      attempt += 1;
      if (attempt >= MAX_TRANSIENT_RETRIES) {
        throw lastErr;
      }
      await page.waitForTimeout(RETRY_INTERVAL_MS);
    }
  }
  throw lastErr || new Error("抖音自主声明选择失败");
}

// 抖音“暂存离开”会跳到上传页。跳转本身不算成功，重新进入投稿页后
// 仅核对平台恢复的内容，不重新填表、不点另一条草稿、也不重试保存。
async function readDyDraftText(page) {
  return page.evaluate((selector) => {
    const title = document.querySelector("input.semi-input");
    const editor = document.querySelector(selector);
    const clean = (s) => String(s || "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();
    if (!title?.getClientRects().length || !editor?.getClientRects().length) return null;
    return { title: clean(title.value), caption: clean(editor.textContent) };
  }, DY_EDITOR_SELECTOR);
}

async function saveDyLocationDraft(page, data, window, event, verifyLocation) {
  const urlBefore = readPageUrl(page);
  const textBefore = await readPageText(page);
  let initial;
  let draftVerdictOverride = { outcome: "unverified", evidence: "未能在抖音暂存页核对本次标题、简介及位置" };
  try {
    await clickDyPublish(page, true, async () => {
      if (!/^https:\/\/creator\.douyin\.com\/creator-micro\/content\/post\/video\/?(?:\?|$)/.test(urlBefore)) {
        throw new Error("抖音视频编辑页地址不符，已中止提交");
      }
      initial = await readDyDraftText(page);
      if (!initial || (!initial.title && !initial.caption)) throw new Error("缺少可核验的抖音草稿内容");
      await verifyLocation();
      if (readPageUrl(page) !== urlBefore) throw new Error("抖音页面已切换，已中止提交");
    });
  } catch (error) {
    error.noRetry = true;
    throw error;
  }
  try {
    await page.waitForFunction(() => {
      if (location.origin !== "https://creator.douyin.com" || location.pathname !== "/creator-micro/content/upload") return false;
      return Array.from(document.querySelectorAll("button,a,span")).some((el) =>
        el.innerText.trim() === "继续编辑" && el.getClientRects().length && getComputedStyle(el).visibility === "visible");
    }, { timeout: 15000, polling: 300 });
    await page.goto(urlBefore, { waitUntil: "domcontentloaded", timeout: 30000 });
    const end = Date.now() + 15000;
    const sameText = (item) => item && item.title === initial.title && item.caption === initial.caption;
    do {
      if (sameText(await readDyDraftText(page)) &&
          /^https:\/\/creator\.douyin\.com\/creator-micro\/content\/post\/video\/?(?:\?|$)/.test(readPageUrl(page))) {
        const editorUrl = readPageUrl(page);
        await verifyLocation(true);
        // 地点可能晚于编辑器恢复，等待期间账号或文案可能变化。
        if (!sameText(await readDyDraftText(page)) || readPageUrl(page) !== editorUrl) break;
        draftVerdictOverride = { outcome: "verified", evidence: "重新打开抖音暂存页，标题、简介和位置一致" };
        break;
      }
      await page.waitForTimeout(350);
    } while (Date.now() < end);
  } catch (_) { /* 提交已发出，重开失败时仅提示核对 */ }
  await replyPublishOutcome({
    page, data, window, event, urlBefore, textBefore, isDraftMode: true, draftVerdictOverride,
    successMessage: "已确认抖音草稿保存成功",
    extraPayload: draftVerdictOverride.outcome === "verified" ? {} : { draftUnverified: true },
  });
}

async function clickDyPublish(page, isDraftMode, beforeClick) {
  const submitSelector = isDraftMode
    ? "#popover-tip-container+button"
    : "#popover-tip-container";
  const submitBtn = await page.waitForSelector(submitSelector, {
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  if (beforeClick) await beforeClick();
  const btnInfo = await submitBtn
    .evaluate((el) => ({
      tag: el.tagName,
      text: String(el.innerText || el.textContent || "").replace(/\s+/g, "").slice(0, 40),
      disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true" || el.isConnected === false),
    }))
    .catch(() => null);
  // 草稿测试不能只相信按钮顺序；入口改版时宁可中止，也不能误触公开发布。
  if (isDraftMode && (!btnInfo || btnInfo.disabled ||
    !/^(?:暂存离开|(?:暂存|存|存为|保存|保存为|存入|保存至|保存到)草稿(?:箱)?)$/.test(btnInfo.text.replace(/\s+/g, "")))) {
    const error = new Error("未能确认抖音存草稿按钮，已中止提交");
    error.noRetry = true;
    throw error;
  }
  await submitBtn.click({ delay: 200 });
  console.log(
    isDraftMode
      ? "[dy] 已点击存草稿按钮 (#popover-tip-container+button)"
      : "[dy] 已点击发布入口 (#popover-tip-container)",
    btnInfo ? JSON.stringify(btnInfo) : ""
  );
}

/** 直接发布的平台侧核验轮询参数：作品入列表有延迟（toast 出现时列表还是旧数据），必须轮询 */
export const DY_PUBLISH_VERIFY_TIMEOUT_MS = 90000;
export const DY_PUBLISH_VERIFY_INTERVAL_MS = 5000;
/** 防旧作误判：只认点击发布前 5 分钟之后入列表的作品 */
const DY_PUBLISH_VERIFY_SINCE_MARGIN_MS = 5 * 60 * 1000;

/**
 * 直接发布后的平台侧核验（背景：已实证 url_changed/toast 成功信号可能为假——
 * 平台未受理时 URL 照样跳转，作品从未出现）。
 * 在页面上下文轮询抖音创作者作品列表内部接口（页面自己的 fetch，免签名），
 * 出现「标题匹配且发布时间晚于点击前 5 分钟」的新作品才算真发布。
 */
export async function verifyDyPublishLanded(
  page,
  expectedTitle,
  { sinceMs = Date.now(), timeoutMs = DY_PUBLISH_VERIFY_TIMEOUT_MS, intervalMs = DY_PUBLISH_VERIFY_INTERVAL_MS } = {}
) {
  const expected = normalizeForCompare(expectedTitle || "").replace(/#/g, "");
  if (!expected) return { verified: false, evidence: "标题为空，无法核验" };
  const sinceFloor = sinceMs - DY_PUBLISH_VERIFY_SINCE_MARGIN_MS;
  const deadline = Date.now() + Math.max(timeoutMs, 0);
  let lastNote = "作品列表查询未返回";
  for (;;) {
    // 注意：evaluate 用字符串形式——生产构建压缩后闭包函数会引用打包作用域的
    // 改名变量（与 bjh「r is not defined」同款坑），页面上下文里直接 ReferenceError
    const r = await page
      .evaluate(`(async () => {
        try {
          const resp = await fetch(
            "/janus/douyin/creator/pc/work_list?scene=star_atlas&device_platform=android&status=0&count=12&max_cursor=0&aid=1128&support_h265=1",
            { credentials: "include" }
          );
          ${DY_WORK_LIST_PARSER}
          const j = await parseDouyinWorks(resp);
          if (!j || j.status_code !== 0) {
            return { ok: false, error: "work_list: " + ((j && (j.status_msg || j.status_code)) || resp.status) };
          }
          return {
            ok: true,
            items: (j.items || []).map((it) => ({
              id: douyinWorkId(it),
              itemTitle: String(it.item_title || ""),
              unavailable: Boolean(it.status && (it.status.is_reviewing || it.status.is_prohibited || it.status.is_delete)),
              title: String(it.description || it.item_title || ""),
              createTime: Number(it.create_time) * 1000,
            })),
          };
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) };
        }
      })()`)
      .catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    if (r.ok) {
      const hits = (r.items || []).filter(
        (w) =>
          w.createTime >= sinceFloor &&
          normalizeForCompare(w.title).replace(/#/g, "").includes(expected)
      );
      const hit = hits[0];
      if (hit) {
        return {
          verified: true,
          // 多条同名作品可沿用原来的发布判据，但不能擅自认领其中一条链接。
          ...(hits.length === 1 && !hit.unavailable && /^\d+$/.test(hit.id) &&
            matchesVideoTitle("抖音", expectedTitle, hit) ? {
            workId: hit.id, workUrl: "https://www.douyin.com/video/" + hit.id,
          } : {}),
          evidence: `作品列表已出现新作品「${hit.title.slice(0, 30)}」（id ${hit.id}）`,
        };
      }
      lastNote = r.items && r.items[0]
        ? `列表最新作品为「${r.items[0].title.slice(0, 20)}」，非本次发布`
        : "列表为空";
    } else {
      lastNote = "作品列表查询失败：" + r.error;
    }
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(intervalMs).catch(() => {});
  }
  return { verified: false, evidence: lastNote };
}


export const DY_EDITOR_SELECTOR = ".zone-container.editor-kit-container";

/** 抖音简介编辑器文本归一：去空白/零宽字符与 #（话题转胶囊后 # 可能消失），用于回读比对 */
function normalizeDyEditorText(str) {
  return normalizeForCompare(str).replace(/#/g, "");
}

async function readDyEditorText(page) {
  return page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? String(el.textContent || "") : "";
    }, DY_EDITOR_SELECTOR)
    .catch(() => "");
}

/**
 * 简介落地判据（防重复发布的核心闸门）。旧判据（前缀 includes + 长度窗口）
 * 的两个漏网场景：
 * - 旧残留是上次草稿的另一个文案：includes 的前缀命中在中间也放行 → 发布时
 *   「残留+新文」一起出去；
 * - 残留文案较短时，叠加成双的长度仍落在以本次 expected 为基准的窗口内。
 * 新判据：
 * ① expected 为空 → landed 必须为空（防空简介发出）
 * ② landed 必须以 expected 头部（前 12 字）开头——锚定在位置 0，前面挂残留必拦
 * ③ 头部锚点不得二次出现——同文案叠加成双必拦
 *    例外：期望文案自身就带两段头部锚点（正文与 #话题同名，如「标题 #标题」）时，
 *    二次出现是正常的，改用归一后整段精确比对（2026-12-06 用户反馈：此类文案被
 *    误判成叠加成双，insertText 兜底反复重写，简介越写越多直至发布中止）
 * ④ 尾部锚点（后 12 字）必须出现——只写了一半必拦
 * ⑤ 长度上下限——下限容忍话题胶囊对中后段文本的改写，上限拦成双
 */
export function checkDescriptionOnce(landed, expected) {
  if (!expected) return !landed;
  if (!landed) return false;
  const prefix = expected.slice(0, 12);
  const suffix = expected.length > 12 ? expected.slice(-12) : "";
  // 话题 # 转胶囊后 # 会消失、空白被吃掉，因此锚点比对同时看「原始」和「归一后」两种视图。
  // normalizeDyEditorText 只抹掉改写差异（去 # / 去空白），不放宽内容本身。
  const normLanded = normalizeDyEditorText(landed);
  const normPrefix = normalizeDyEditorText(prefix);
  const normSuffix = normalizeDyEditorText(suffix);
  // ③ 的例外：不能只关掉 ③ 靠长度窗口兜——「旧残留 + 本次文案」为 12+24=36 字，
  // 仍落在上限 40 内会被放行，所以这一支要求整段完全一致。
  if (normPrefix && normalizeDyEditorText(expected).indexOf(normPrefix, 1) !== -1) {
    return normLanded === normalizeDyEditorText(expected);
  }
  // ① 前缀锚定：锚在位置 0，原始或归一后命中其一即可（防前残留叠加）
  if (prefix && !landed.startsWith(prefix) && !(normPrefix && normLanded.startsWith(normPrefix))) {
    return false;
  }
  // ② 前缀不得二次出现：任一视图检测到二次出现即拦（防同文案叠加成双）
  if (
    prefix &&
    (landed.indexOf(prefix, 1) !== -1 ||
      (normPrefix && normLanded.indexOf(normPrefix, 1) !== -1))
  ) {
    return false;
  }
  // ③ 尾部锚点：同样在归一后文本上比对（防只写了一半）
  if (normSuffix && !normLanded.includes(normSuffix)) return false;
  // ④ 长度窗口：下限防只写一半，上限防成双
  if (landed.length < expected.length - 12) return false;
  return landed.length <= Math.ceil(expected.length * 1.3) + 8;
}

/**
 * 页面上下文内共用的 Slate fiber 探测：向上最多 60 层找带 text + onChange 的
 * memoizedProps。op="read" 读 Slate state；op="clear" 按 mode 重置 state。
 * 单独抽出来是因为 page.evaluate 的函数会被序列化、拿不到外部闭包，
 * readDySlateState 与 trySlateClear 只能共用这一份遍历逻辑。
 */
async function dySlateOp(page, { op = "read", mode } = {}) {
  return page
    .evaluate(({ sel, op, mode }) => {
      const root = document.querySelector(sel);
      if (!root) return { available: false, reason: "no-root" };
      const editable = root.matches('[contenteditable="true"]')
        ? root
        : root.querySelector('[contenteditable="true"]');
      const node = editable || root;
      const key = Object.keys(node).find(
        (k) =>
          k.startsWith("__reactFiber$") ||
          k.startsWith("__reactInternalInstance$")
      );
      if (!key) return { available: false, reason: "no-fiber" };
      let slate = null;
      for (let fiber = node[key], i = 0; fiber && i < 60; i++, fiber = fiber.return) {
        const p = fiber.memoizedProps || {};
        if (p.text !== undefined && typeof p.onChange === "function") {
          slate = p;
          break;
        }
      }
      if (!slate) return { available: false, reason: "no-editor-props" };
      const state = {
        available: true,
        text: String(slate.text ?? ""),
        textExtraLen: Array.isArray(slate.textExtra) ? slate.textExtra.length : -1,
      };
      if (op !== "clear") return state;
      const info = {
        textType: typeof slate.text,
        textPreview: String(slate.text || "").slice(0, 40),
        textExtraType: Array.isArray(slate.textExtra)
          ? `array(${slate.textExtra.length})`
          : typeof slate.textExtra,
      };
      try {
        if (mode === "empty") slate.onChange("");
        else if (mode === "emptyArray") slate.onChange("", []);
        else if (mode === "object") slate.onChange({ text: "", textExtra: [] });
        else return { available: true, ok: false, reason: "bad-mode", info };
      } catch (e) {
        return { available: true, ok: false, reason: String(e && e.message), info };
      }
      return { available: true, ok: true, info, mode };
    }, { sel: DY_EDITOR_SELECTOR, op, mode })
    .catch((e) => ({ available: false, reason: String(e && e.message) }));
}

/**
 * 判定回读是否「叠加成双」：expected 连续出现两次，或长度接近两倍。
 * 命中说明清空失效（Slate 旧 state 被重渲染），此时应重清而不是继续写。
 *
 * 注意：**不能**只看长度比例。3 字文案 + 3 字前残留也正好是 2 倍，
 * 那是「残留」不是「双份」，误判会跳过本该生效的 insertText 兜底。
 * 因此长度比例只在「文本确有重复痕迹」时才算数：要求首尾都命中 expected。
 */
export function looksLikeDoubledLanding(landed, expected) {
  const l = normalizeDyEditorText(landed || "");
  const e = normalizeDyEditorText(expected || "");
  if (!l || !e) return false;
  if (l.includes(e + e)) return true;
  // 胶囊改写可能让 e+e 对不上，但必须同时满足：以 expected 开头 且 以 expected 结尾
  // （即首尾各一份，中间被吃掉），且总长度落在两倍附近。
  const headTailDoubled =
    l.startsWith(e) &&
    l.endsWith(e) &&
    l.length >= e.length * 1.8 &&
    l.length <= e.length * 2.2;
  return headTailDoubled && l.length >= e.length * 2 - 2;
}

/**
 * 尝试用抖音简介编辑器的 Slate onChange 直接重置状态。
 * mode: object → onChange({text:"",textExtra:[]})（现网生效）；
 *       emptyArray → onChange("",[])；empty → onChange("")（兼容旧实现）。
 * 只返回“调用是否成功”，是否真正清空由 clearDyEditor 双视图回读判定。
 */
async function trySlateClear(page, mode) {
  const r = await dySlateOp(page, { op: "clear", mode });
  if (r && r.ok) return r;
  return {
    ok: false,
    reason: (r && r.reason) || "unknown",
    info: r && r.info,
  };
}

/**
 * 读取 Slate 内部 state（DOM textContent 之外的第二个视图）。
 * 拿不到 fiber 时返回 {available:false}——Windows 上常见，调用方不得据此
 * 认为“清空确定成功”。
 */
async function readDySlateState(page) {
  const r = await dySlateOp(page, { op: "read" });
  if (!r || !r.available) return { available: false };
  return {
    available: true,
    text: String(r.text ?? ""),
    textExtraLen: typeof r.textExtraLen === "number" ? r.textExtraLen : -1,
  };
}

/**
 * 双视图清空判定：DOM 回读为空 且（Slate 可得时）Slate state 也空。
 * 只看 DOM 会把「键盘全选只删 DOM、Slate state 仍保留旧值」误判为已清空，
 * 随后 type 会被 Slate 基于旧 state 重渲染成双份。
 * Slate 不可得时只能凭 DOM 判定，返回 verified=false（清空未验证）。
 */
export async function verifyDyEditorEmpty(page) {
  const domEmpty = !normalizeDyEditorText(await readDyEditorText(page));
  if (!domEmpty) return { cleared: false, verified: false };
  const slate = await readDySlateState(page);
  if (!slate.available) return { cleared: true, verified: false };
  const slateEmpty =
    !normalizeDyEditorText(slate.text) && slate.textExtraLen <= 0;
  return slateEmpty
    ? { cleared: true, verified: true }
    : { cleared: false, verified: false };
}

/**
 * 强制全选覆盖清空：execCommand selectAll + delete + insertText("") 能穿透到
 * Slate state，是键盘全选（只删 DOM 节点）失效时的兜底。
 */
async function forceOverwriteClearDyEditor(page) {
  const ran = await page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.focus();
      const editable = el.matches('[contenteditable="true"]')
        ? el
        : el.querySelector('[contenteditable="true"]') || el;
      editable.focus();
      try {
        if (!document.execCommand) return false;
        document.execCommand("selectAll");
        document.execCommand("delete");
        document.execCommand("insertText", false, "");
        return true;
      } catch (_) {
        return false;
      }
    }, DY_EDITOR_SELECTOR)
    .catch(() => false);
  if (!ran) return { cleared: false, verified: false };
  return verifyDyEditorEmpty(page);
}

/**
 * v0.13.5 时代实证有效的清空手法（抖音页面 13.5，见仓库提交 252cefb 的 dy.js）：
 * focus → selection.selectAllChildren → execCommand("delete")。
 * 部分电脑拿不到 Slate fiber props，这条是它们唯一可靠的清空路径；
 * 注意不做内层 editable 三击等会扰动光标/选区的操作。
 */
async function clearDyEditorLegacy(page) {
  await page
    .evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return;
      el.focus();
      const s = window.getSelection && window.getSelection();
      if (s && s.selectAllChildren) {
        try {
          s.selectAllChildren(el);
          if (document.execCommand) document.execCommand("delete");
        } catch (_) {}
      }
    }, DY_EDITOR_SELECTOR)
    .catch(() => {});
  return verifyDyEditorEmpty(page);
}

/**
 * 清空抖音简介编辑器：Slate 状态重置优先（能清 #话题胶囊）→
 * v0.13.5 实证手法（focus+selectAllChildren+execCommand delete）→
 * 键盘全选/Control 兜底；返回回读是否为空。
 * 顺序依据：部分电脑（抖音页面 13.5）拿不到 Slate fiber，且「内层 editable
 * 三击 + Cmd+A」这类操作会扰动光标/选区，反而干扰其后才执行的 execCommand
 * 清空（2026-11 用户反馈有的电脑清空后简介叠加成双）。
 */
async function clearDyEditor(page) {
  const mod = process.platform === "darwin" ? "Meta" : "Control";

  // 1) Slate 编辑器状态重置：fiber 上暴露 text/textExtra/onChange，
  //    直接 onChange 清空可连 #话题胶囊一起清掉。异步函数不能塞进
  //    page.evaluate（Babel regenerator 在页面上下文未定义），故每次只调一种签名。
  let slateInfo = null;
  for (const mode of ["object", "emptyArray", "empty"]) {
    const r = await trySlateClear(page, mode);
    if (!r.ok) continue;
    slateInfo = r.info;
    let cleared = false;
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(100);
      if (!normalizeDyEditorText(await readDyEditorText(page))) {
        cleared = true;
        break;
      }
    }
    if (cleared) {
      console.log(`[dy] 简介编辑器已清空（Slate onChange ${mode}）`);
      return verifyDyEditorEmpty(page);
    }
  }
  console.log(
    "[dy] Slate 状态重置未成功，走 v0.13.5 实证手法兜底",
    JSON.stringify(slateInfo)
  );

  // 2) v0.13.5 实证手法：selection API + execCommand("delete")
  const legacy = await clearDyEditorLegacy(page);
  if (legacy.cleared) {
    console.log("[dy] 简介编辑器已通过 selectAllChildren+execCommand 清空");
    return legacy;
  }

  // 3) 键盘兜底：点容器聚焦 → 全选 → 退格
  try {
    await page.click(DY_EDITOR_SELECTOR, { clickCount: 3, delay: 20 });
  } catch (_) {}
  try {
    await page.keyboard.down(mod);
    await page.keyboard.press("a");
    await page.keyboard.up(mod);
  } catch (_) {}
  try {
    await page.keyboard.press("Backspace");
  } catch (_) {}
  const keyboardCleared = await verifyDyEditorEmpty(page);
  if (keyboardCleared.cleared) {
    console.log("[dy] 简介编辑器已通过键盘全选清空");
    return keyboardCleared;
  }

  // 4) 换 Control 再试（部分 Chromium 构建把全选映射到 Ctrl）
  try {
    await page.click(DY_EDITOR_SELECTOR);
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
  } catch (_) {}
  return verifyDyEditorEmpty(page);
}

/**
 * 抖音简介（含 #标签）填写：确认清空 → 键盘输入 → 回读校验（checkDescriptionOnce
 * 防重复判据），未落地则分层重试：
 *   奇数次 = 现行流（Slate 状态重置清空 + 键盘输入）
 *   偶数次 = v0.13.5 原版流（容器 click 定位光标 → focus+selectAllChildren+
 *            execCommand 清空 → 键盘输入，见仓库提交 252cefb——抖音页面 13.5 上
 *            实证有效，兼容拿不到 Slate fiber 的机器）
 * 每次校验失败再走 execCommand insertText 整段兜底重写；
 * 重试 maxAttempts 次仍失败抛错中止发布（对齐快手 fillKsDescription 策略）：
 * 宁可走失败上报/自动重试，也不能发出空简介或与旧草稿叠加成双的作品。
 */
export async function fillDyDescription(
  page,
  description,
  pressSpaceAfter,
  { maxAttempts = 3 } = {}
) {
  await page.waitForSelector(DY_EDITOR_SELECTOR, {
    timeout: WAIT_SELECTOR_APPEAR_MS,
  });
  const expected = normalizeDyEditorText(description || "");
  const landedOk = (landed) => checkDescriptionOnce(landed, expected);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const legacyPath = attempt % 2 === 0;
    try {
      await page.click(DY_EDITOR_SELECTOR); // 定位光标 + 聚焦
    } catch (_) {
      /* click 偶发失败不致命，clearDyEditor 内有 focus 兜底 */
    }
    let cleared = { cleared: true, verified: true };
    if (legacyPath) {
      // B 流（v0.13.5 原版）：focus + selectAllChildren + execCommand 清空
      cleared = await clearDyEditorLegacy(page);
    } else {
      // A 流：Slate 状态重置优先 → v0.13.5 手法 → 键盘全选兜底
      cleared = await clearDyEditor(page);
    }
    if (!cleared.cleared) {
      console.warn(
        `[dy] 第 ${attempt} 次清空简介编辑器失败（旧内容仍在），重试`
      );
      continue;
    }
    // 双视图判定：DOM 空但 Slate state 未知时，先做「强制全选覆盖」——
    // execCommand selectAll+delete 走 Slate 编辑管线，能把 state 也清掉。
    // 强制覆盖后只要 DOM 空就放行输入：拿不到 fiber 的 Windows 机器 verified
    // 恒为 false，若因此跳过输入会永远发不出简介；残留叠加风险由回读 +
    // looksLikeDoubledLanding 兜底拦截（命中即跳过 insertText、换手法重试）。
    if (!cleared.verified) {
      const forced = await forceOverwriteClearDyEditor(page);
      if (!forced.cleared) {
        console.warn(
          `[dy] 第 ${attempt} 次清空未验证（Slate state 未知），强制覆盖后 DOM 仍非空，重试`
        );
        continue;
      }
    }
    if (description) {
      await page.keyboard.type(description, { delay: 50 });
    }
    // 抖音话题只有遇到空格/回车才会把当前 #xxx 转成话题胶囊；
    // 末尾补一次空格触发，否则最后一个标签不被识别。
    if (pressSpaceAfter) {
      await page.keyboard.press("Space");
    }

    let landed = normalizeDyEditorText(await readDyEditorText(page));
    if (landedOk(landed)) {
      if (attempt > 1) console.log(`[dy] 简介已在第 ${attempt} 次尝试写入`);
      return;
    }
    // 叠加成双 = 清空失效（Slate 旧 state 被重渲染）。此时 insertText 兜底是基于
    // 旧选区/旧 state 写入，只会继续叠加，必须跳过兜底、直接换更强的清空手法重试。
    if (looksLikeDoubledLanding(landed, expected)) {
      console.warn(
        `[dy] 第 ${attempt} 次简介叠加成双（期望 ${expected.length} 字，回读 ${landed.length} 字），判定为清空失效：跳过 insertText 兜底，改用强制覆盖清空后重试`
      );
      continue;
    }
    console.warn(
      `[dy] 第 ${attempt} 次简介未落地（期望 ${expected.length} 字，回读 ${landed.length} 字：「${landed.slice(0, 60)}」），execCommand insertText 兜底重写`
    );

    // 兜底：全选删除后 insertText 整段写入（对富文本组件比键盘事件可靠）
    await page.evaluate((payload) => {
      const el = document.querySelector(payload.sel);
      if (!el) return;
      el.focus();
      if (document.createRange && window.getSelection) {
        try {
          const r = document.createRange();
          r.selectNodeContents(el);
          const s = window.getSelection();
          s.removeAllRanges();
          s.addRange(r);
        } catch (_) {}
      }
      if (document.execCommand) {
        document.execCommand("delete");
        document.execCommand("insertText", false, payload.text);
      }
    }, { sel: DY_EDITOR_SELECTOR, text: description || "" });
    if (pressSpaceAfter) {
      await page.keyboard.press("Space");
    }

    landed = normalizeDyEditorText(await readDyEditorText(page));
    if (landedOk(landed)) {
      console.log(
        `[dy] 简介已通过 execCommand 兜底写入（第 ${attempt} 次尝试）`
      );
      return;
    }
  }

  const finalText = normalizeDyEditorText(await readDyEditorText(page));
  throw new Error(
    `抖音简介填写失败：尝试 ${maxAttempts} 次后文案仍未正确写入编辑器（编辑器当前 ${finalText.length} 字：「${finalText.slice(0, 60)}」，期望 ${expected.length} 字），为避免发出空简介/内容叠加的作品已中止本次发布`
  );
}

/** 抖音标题全量归一比对：不仅检查前 8 字，连尾字截断也能抓出 */
export function isDyTitleComplete(typed, expected) {
  const want = normalizeForCompare(expected);
  if (!want) return true;
  return normalizeForCompare(typed) === want;
}

function buildDyTitleMismatchError(context, typed, expected) {
  const expectedLen = countCodePoints(expected);
  const actualLen = countCodePoints(typed);
  const prefix = context ? `${context}` : "";
  if (typed && matchesHead(typed, expected) && actualLen < expectedLen) {
    const err = new Error(
      `${prefix}标题被抖音页面截断（期望 ${expectedLen} 字，实际仅写入 ${actualLen} 字：「${typed}」），请缩短至 ${PLATFORM_TITLE_LIMITS["抖音"]} 字以内`
    );
    err.noRetry = true;
    err.effectiveTitle = typed;
    err.titleTruncated = true;
    return err;
  }
  return new Error(
    `${prefix}标题未完整写入（期望 ${expectedLen} 字「${head(expected)}」，实得 ${actualLen} 字）`
  );
}

/**
 * 浏览器端探针：检测抖音视频上传状态（必须自包含、无外部闭包、无 async/await）。
 *
 * 严格防误判规则：
 * 1) 优先判就绪（<video src*="douyin.com"> + .rc-slider.rc-slider-horizontal），
 *    就绪即立刻返回 ready，彻底规避「重新上传」等常驻按钮干扰；
 * 2) 永不匹配裸「重新上传」按钮；
 * 3) 跳过表单输入/富文本编辑器、script/style、发文助手面板、以及右侧手机预览区中
 *    复述用户标题/简介的文本；
 * 4) 跳过瞬时自动重试提示（正在重试/自动重试/重试中）。
 */
export function probeDyUploadState(probeConfig) {
  var videos = document.querySelectorAll("video");
  for (var i = 0; i < videos.length; i++) {
    var v = videos[i];
    var src = v.currentSrc || v.getAttribute("src") || "";
    if (src.indexOf("douyin.com") === -1) continue;
    var parent = v.parentElement;
    if (parent && parent.querySelector(".rc-slider.rc-slider-horizontal")) {
      return { state: "ready" };
    }
  }

  var failRe =
    /(?:视频)?上传失败|转码失败|文件解析失败|解析失败|网络(?:异常|错误|中断|断开)/;
  var retryRe = /正在重试|自动重试|重试中|重新连接中/;
  var excludeContainerRe =
    /assistant|helper|preview-caption|phone-preview|發文助手|发文助手/i;
  var titlePrefix = (probeConfig && probeConfig.titlePrefix) || "";
  var descPrefix = (probeConfig && probeConfig.descPrefix) || "";
  var submittedTitleNorm =
    (probeConfig && probeConfig.submittedTitleNorm) || "";
  var submittedDescNorm =
    (probeConfig && probeConfig.submittedDescNorm) || "";

  var isVisible = function (el) {
    if (!el || typeof el.getBoundingClientRect !== "function") return false;
    var rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    if (typeof getComputedStyle === "function") {
      var st = getComputedStyle(el);
      if (
        st &&
        (st.display === "none" ||
          st.visibility === "hidden" ||
          st.opacity === "0")
      ) {
        return false;
      }
    }
    return true;
  };

  var isExcludedAncestor = function (el) {
    if (
      el.closest &&
      el.closest(
        "input, textarea, [contenteditable='true'], .semi-input, .zone-container.editor-kit-container, script, style, noscript, template"
      )
    ) {
      return true;
    }
    var cur = el;
    for (var depth = 0; depth < 6 && cur; depth++) {
      var cls =
        typeof cur.className === "string"
          ? cur.className
          : String((cur.getAttribute && cur.getAttribute("class")) || "");
      var id = String((cur.getAttribute && cur.getAttribute("id")) || "");
      var testId = String(
        (cur.getAttribute && cur.getAttribute("data-testid")) || ""
      );
      if (excludeContainerRe.test(cls + " " + id + " " + testId)) return true;
      cur = cur.parentElement;
    }
    var p = el.parentElement;
    for (var up = 0; up < 3 && p; up++) {
      var pText = String(p.innerText || p.textContent || "").replace(/\s+/g, "");
      if (pText.length > 0 && pText.length <= 400) {
        if (pText.indexOf("发文助手") !== -1) return true;
        if (
          titlePrefix &&
          titlePrefix.length >= 4 &&
          pText.indexOf(titlePrefix) !== -1 &&
          !/^(?:视频)?上传失败/.test(pText)
        ) {
          return true;
        }
        if (
          descPrefix &&
          descPrefix.length >= 4 &&
          pText.indexOf(descPrefix) !== -1 &&
          !/^(?:视频)?上传失败/.test(pText)
        ) {
          return true;
        }
      }
      p = p.parentElement;
    }
    return false;
  };

  var nodes = document.querySelectorAll("div, span, p, a, strong, em, li");
  for (var j = 0; j < nodes.length; j++) {
    var el = nodes[j];
    if (!isVisible(el)) continue;
    if (isExcludedAncestor(el)) continue;
    var raw = String(el.innerText || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!raw || raw.length > 80) continue;
    var norm = raw.replace(/\s+/g, "");
    if (!failRe.test(norm)) continue;
    if (retryRe.test(norm)) continue;
    if (norm.indexOf("发文助手") !== -1) continue;
    if (titlePrefix && titlePrefix.length >= 4 && norm.indexOf(titlePrefix) !== -1) {
      continue;
    }
    if (descPrefix && descPrefix.length >= 4 && norm.indexOf(descPrefix) !== -1) {
      continue;
    }
    var isCoreFailText =
      /^(?:视频)?上传失败(?:[，,！!。]|$)/.test(norm) ||
      /^(?:转码失败|文件解析失败|解析失败)(?:[，,！!。]|$)/.test(norm);
    if (
      !isCoreFailText &&
      norm.length >= 6 &&
      ((submittedTitleNorm && submittedTitleNorm.indexOf(norm) !== -1) ||
        (submittedDescNorm && submittedDescNorm.indexOf(norm) !== -1))
    ) {
      continue;
    }
    // 若子元素本身已命中失败文案，跳过外层容器，取最内层准确提示
    var hasMatchingChild = false;
    var children = el.querySelectorAll
      ? el.querySelectorAll("div, span, p, a, strong, em, li")
      : [];
    for (var k = 0; k < children.length; k++) {
      var child = children[k];
      if (!isVisible(child)) continue;
      var cNorm = String(child.innerText || child.textContent || "").replace(
        /\s+/g,
        ""
      );
      if (cNorm && cNorm.length <= 80 && failRe.test(cNorm) && !retryRe.test(cNorm)) {
        hasMatchingChild = true;
        break;
      }
    }
    if (hasMatchingChild) continue;
    return { state: "failed", reason: raw.slice(0, 80) };
  }

  return { state: "pending" };
}

/**
 * 等待抖音视频上传与预览就绪；同时监测登录跳转与连续 2 轮确认的上传失败，
 * 避免上传失败后在页面空转 3 小时。
 */
export async function waitForDyUploadReady(
  page,
  text = {},
  {
    totalMs = WAIT_UPLOAD_PROCESSING_MS,
    stepMs = 2000,
    requiredFailTicks = 2,
    heartbeatMs = 25000,
  } = {}
) {
  const submittedTitleNorm = normalizeForCompare(text.title || "");
  const submittedDescNorm = normalizeForCompare(
    sliceCodePoints(text.description || "", 200)
  );
  const probeConfig = {
    titlePrefix: sliceCodePoints(submittedTitleNorm, 12),
    descPrefix: sliceCodePoints(submittedDescNorm, 16),
    submittedTitleNorm,
    submittedDescNorm,
  };

  let consecutiveFailures = 0;
  let lastFailReason = "";

  const outcome = await pollPageUntil(
    page,
    probeDyUploadState,
    totalMs,
    stepMs,
    "等待抖音视频上传/转码就绪超时",
    {
      pageArgs: [probeConfig],
      heartbeatMs,
      onHeartbeat: (elapsedMs) => {
        console.log(
          `[dy] 等待视频上传/转码就绪中（已等待 ${Math.round(
            elapsedMs / 1000
          )}s）...`
        );
      },
      onBeforeTick: () => {
        const currentUrl =
          page && typeof page.url === "function" ? String(page.url() || "") : "";
        if (currentUrl && isPlatformLoginUrl("抖音", currentUrl)) {
          const err = new Error(
            `抖音登录状态已失效，上传等待期间页面跳转到登录页（${currentUrl}）`
          );
          err.loginRequired = true;
          throw err;
        }
      },
      acceptResult: (res) => {
        if (res === true || (res && res.state === "ready")) {
          consecutiveFailures = 0;
          lastFailReason = "";
          return { state: "ready" };
        }
        if (res && res.state === "failed") {
          consecutiveFailures++;
          lastFailReason = res.reason || "上传失败";
          console.warn(
            `[dy] 检测到疑似上传失败（第 ${consecutiveFailures}/${requiredFailTicks} 次确认）：${lastFailReason}`
          );
          if (consecutiveFailures >= requiredFailTicks) {
            return { state: "failed", reason: lastFailReason };
          }
          return false;
        }
        consecutiveFailures = 0;
        lastFailReason = "";
        return false;
      },
    }
  );

  // 兼容单测中 pollPageUntil 直接返回 true / undefined 的桩实现
  if (outcome && outcome.state === "failed") {
    throw new Error(
      `抖音视频上传失败（页面提示「${outcome.reason || "上传失败"}」）`
    );
  }
}

/** 标题复核：被动掉（简介区 Slate 重置/重填会触发重渲染）或被截断就重输一次，失败抛错 */
async function ensureDyTitleIntact(page, title, { context = "" } = {}) {
  const titleInput = await page.$(".semi-input");
  if (!titleInput) {
    throw new Error(`${context}未找到标题输入框`);
  }
  const readTitle = () =>
    titleInput
      .evaluate((el) => String(el.value || el.textContent || "").trim())
      .catch(() => "");
  const current = await readTitle();
  if (isDyTitleComplete(current, title)) return;
  console.warn(
    `[dy] ${context}标题回读不完整（期望 ${countCodePoints(
      title
    )} 字，实得 ${countCodePoints(current)} 字），重输一次`
  );
  await replaceAllText(page, titleInput, title, 80);
  const again = await readTitle();
  if (!isDyTitleComplete(again, title)) {
    throw buildDyTitleMismatchError(context, again, title);
  }
}

/**
 * 发布前硬清空简介编辑器（不信任任何「清空成功」的推断，逐次确认）。
 *
 * 背景：抖音创作页同分区会恢复上次未提交的简介，而 Windows 后台窗口下
 * execCommand("delete") 可能静默失效。清空不干净时输入新文案会拼成双份
 *（11月20日实战：期望 12 字，回读 24 字）。
 *
 * 做法：多手法轮换（execCommand 全选覆盖 → 键盘全选 → Slate onChange），
 * 每次都回读 DOM + Slate 双视图确认；全部失败则返回 cleared:false，
 * 由调用方中止发布（宁可发布失败，也不发双份简介）。
 */
export async function hardClearDyEditor(page, { maxRounds = 3 } = {}) {
  const before = normalizeDyEditorText(await readDyEditorText(page));
  const beforeSlate = await readDySlateState(page);
  console.log(
    `[dy] 硬清空前编辑器内容：DOM ${before.length} 字「${before.slice(0, 60)}」` +
      `，Slate ${beforeSlate.available ? `${normalizeDyEditorText(beforeSlate.text).length} 字` : "不可得"}`
  );

  const strategies = [
    {
      name: "execCommand 全选覆盖",
      run: (p) => forceOverwriteClearDyEditor(p),
    },
    {
      name: "Slate onChange 重置",
      run: async (p) => {
        for (const mode of ["object", "emptyArray", "empty"]) {
          const r = await trySlateClear(p, mode);
          if (r && r.ok) break;
        }
        return verifyDyEditorEmpty(p);
      },
    },
    {
      name: "selectAllChildren + delete",
      run: (p) => clearDyEditorLegacy(p),
    },
    {
      name: "键盘全选 + Backspace",
      run: async (p) => {
        const mod = process.platform === "darwin" ? "Meta" : "Control";
        try {
          await p.click(DY_EDITOR_SELECTOR, { clickCount: 3, delay: 20 });
        } catch (_) {}
        try {
          await p.keyboard.down(mod);
          await p.keyboard.press("a");
          await p.keyboard.up(mod);
          await p.keyboard.press("Backspace");
        } catch (_) {}
        return verifyDyEditorEmpty(p);
      },
    },
  ];

  for (let round = 1; round <= maxRounds; round++) {
    for (const s of strategies) {
      const r = await s.run(page);
      if (r && r.cleared) {
        console.log(
          `[dy] 硬清空成功（第 ${round} 轮 / ${s.name}）${
            r.verified ? "" : "（Slate state 不可得，仅 DOM 判定）"
          }`
        );
        return { cleared: true, verified: Boolean(r.verified), strategy: s.name };
      }
    }
    // 一轮全失败，等页面稳定后重试（恢复弹层/重渲染可能正在发生）
    await page.waitForTimeout(400);
  }

  const after = normalizeDyEditorText(await readDyEditorText(page));
  console.warn(
    `[dy] 硬清空失败（${maxRounds} 轮 × ${strategies.length} 种手法），编辑器仍有 ${after.length} 字「${after.slice(0, 60)}」`
  );
  return { cleared: false, verified: false, strategy: null };
}

/**
 * 发布前最后一道闸：复核简介未重复/未残缺。从填完简介到点发布之间还有
 * 封面设置（25s 落定等待）、引导弹窗、自主声明弹窗、商品挂车等步骤，都可能
 * 动过编辑器状态；点发布后再发现就晚了。
 *
 * 复核不通过时**先硬清空再重填**（不直接调 fillDyDescription 追加——
 * 编辑器里可能残留上次恢复的双份文案，追加只会继续叠加），
 * 硬清空失败则中止发布。
 */
async function verifyDyDescriptionBeforePublish(page, text, data) {
  const expected = normalizeDyEditorText(text.description || "");
  await page
    .waitForSelector(DY_EDITOR_SELECTOR, { timeout: WAIT_SELECTOR_APPEAR_MS })
    .catch(() => {});
  let landed = normalizeDyEditorText(await readDyEditorText(page));
  if (checkDescriptionOnce(landed, expected)) return;

  // 证据快照：把页面恢复出来的内容完整记下来，便于真机排查
  //（这是抖音同分区自动恢复的表现，不是本次输入的结果）
  console.warn(
    `[dy] 发布前简介复核不通过（期望 ${expected.length} 字，实得 ${landed.length} 字），` +
      `页面现有内容：「${landed.slice(0, 200)}」`
  );
  if (expected && landed.includes(expected + expected)) {
    console.warn("[dy] 检测到当前简介=期望文案×2，判定为上次残留叠加成双");
  }

  const cleared = await hardClearDyEditor(page);
  if (!cleared.cleared) {
    throw new Error(
      `发布前无法清空简介编辑器（页面残留 ${landed.length} 字），` +
        `为避免发出重复/残缺简介的作品已中止本次发布。请手动在抖音创作页清空简介后重试`
    );
  }

  await fillDyDescription(
    page,
    text.description,
    normalizeVideoTags(data.data.tags).length > 0
  );
  landed = normalizeDyEditorText(await readDyEditorText(page));
  if (!checkDescriptionOnce(landed, expected)) {
    throw new Error(
      `发布前简介复核失败（期望 ${expected.length} 字，实得 ${landed.length} 字：「${landed.slice(0, 60)}」），为避免发出重复/残缺简介的作品已中止本次发布`
    );
  }
  console.log("[dy] 发布前简介复核通过（已硬清空重填）");
  // 重填会触发描述区重渲染，复核标题没被顺手清掉（空标题发布后补不回来）
  await ensureDyTitleIntact(page, text.title, { context: "发布前复核重填后" });
}

// 提交前只读拍一份作品列表，排除同名旧作品；与发布窗共用实际 session。
export async function readExistingDyWorkIds(page, window, useragent) {
  const probe = new BrowserWindow({ show: false, webPreferences: {
    session: window.webContents.session, contextIsolation: true, nodeIntegration: false,
  } });
  try {
    if (useragent) probe.webContents.setUserAgent(useragent);
    const listPage = await pie.getPage(page.browser(), probe);
    const items = await readDyWorkList(listPage, () => probe.loadURL(
      "https://creator.douyin.com/creator-micro/content/manage"));
    if (!items || items.some(item => typeof item.aweme_id !== "string")) {
      throw new Error("无法读取抖音提交前作品列表，已停止排期，请稍后重试");
    }
    return items.map(item => item.aweme_id);
  } finally {
    if (!probe.isDestroyed()) probe.destroy();
  }
}

export default async function (page, data, window, event) {
  const nativeSchedule = Boolean(data.nativeScheduleAt || data.scheduleMode === "native");
  let nativeSubmitAttempted = false;
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  if (nativeSchedule) {
    try {
      if (isDraftMode) throw new Error("原生定时不能同时保存为草稿");
      await prepareDyNativeSchedule(page, data.nativeScheduleAt);
    } catch (error) {
      await replyPublishFailure({ page, data, window, event, message: error.message });
      return;
    }
  }
  // 文案在顶部解析：简介填写与发布前复核（第二个 try 块）都要用
  const text = buildPlatformVideoText("抖音", data.data);

  // 防御性前置校验：抖音标题硬限 30 字（按 Unicode 码点 1:1 计字），
  // 超长时直接中止且不触发无意义的 5 轮重传
  const titleCheck = validatePlatformTitle("抖音", text.title);
  if (!titleCheck.ok) {
    console.error(`❌ ${titleCheck.error}`);
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: titleCheck.error,
      extraPayload: { noRetry: true },
      closeWindow: true,
    });
    return;
  }

  try {
    // 等待 name=upload-btn 的 input 出现
    await page.waitForSelector('input[name="upload-btn"]', {
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    const uploadInputs = await page.$$('input[name="upload-btn"]');
    // 取最后一个 input 元素
    const uploadFileHandle = uploadInputs[uploadInputs.length - 1];
    await uploadFileHandle.uploadFile(path.resolve(data.filePath));
  } catch (e) {
    // 上传失败必须阻断：文件没进上传区还继续填表点发布，会发出残缺作品
    console.error("❌ 输入文件失败", e);
    if (
      isPageClosedError(e) &&
      window &&
      typeof window.isDestroyed === "function" &&
      window.isDestroyed()
    ) {
      return;
    }
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `抖音视频上传失败: ${(e && e.message) || String(e)}`,
      closeWindow: true,
    });
    return;
  }
  try {
    await page.waitForSelector(".semi-input", {
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    // 获取元素句柄
    const input = await page.$(".semi-input");
    // 点击并清空内容
    await input.click({ clickCount: 3 }); // 三击全选
    await page.keyboard.press("Backspace"); // 删除内容
    await page.type(".semi-input", text.title, { delay: 50 });
    // 全量回读校验：不仅防空写，也拦截抖音输入框在 30 字处静默截断尾部
    const readTitle = () =>
      input
        .evaluate((el) => String(el.value || el.textContent || "").trim())
        .catch(() => "");
    let typedTitle = await readTitle();
    if (!isDyTitleComplete(typedTitle, text.title)) {
      console.warn(
        `[dy] 标题回读不完整，重输一次（期望 ${countCodePoints(
          text.title
        )} 字「${head(text.title)}」，实得 ${countCodePoints(typedTitle)} 字）`
      );
      await replaceAllText(page, input, text.title, 80);
      typedTitle = await readTitle();
      if (!isDyTitleComplete(typedTitle, text.title)) {
        throw buildDyTitleMismatchError("", typedTitle, text.title);
      }
    }

    // 描述（含 #标签）填写：确认清空 + 键盘输入 + 回读校验 + execCommand 兜底。
    // 必须清掉旧内容：抖音创作页同分区会恢复上次编辑的简介，清空失效时
    // 新简介会追加在旧内容后面 → 内容和标签成双，多次发布无限累加
    //（Windows 后台窗口下 execCommand("delete") 静默失效，2026-11-01 用户反馈）。
    await fillDyDescription(
      page,
      text.description,
      normalizeVideoTags(data.data.tags).length > 0
    );

    // Slate 状态重置会触发描述区重渲染，复核标题没有被动掉（空标题发布后补不回来）
    await ensureDyTitleIntact(page, text.title, { context: "简介填写后" });
  } catch (e) {
    console.error("❌ 输入标题失败", e);
    if (
      isPageClosedError(e) &&
      window &&
      typeof window.isDestroyed === "function" &&
      window.isDestroyed()
    ) {
      return;
    }
    const extraPayload = {};
    if (e && e.noRetry) extraPayload.noRetry = true;
    if (e && e.effectiveTitle) extraPayload.effectiveTitle = e.effectiveTitle;
    if (e && e.titleTruncated) extraPayload.titleTruncated = true;
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `抖音标题/简介填写失败: ${(e && e.message) || String(e)}`,
      extraPayload,
      closeWindow: true,
    });
    return;
  }

  try {
    // 等待视频预览就绪；同步监测登录跳转、关窗断开及连续 2 轮确认的上传失败提示
    await waitForDyUploadReady(page, text);

    // 「保存权限」区域往往在预览视频就绪后才挂载；放在预览等待之后，并放宽文案/控件匹配
    await page.waitForFunction(
      () => {
        const norm = (t) => String(t).replace(/\s+/g, "").trim();
        const hasSaveTitleIn = (root) =>
          [...root.querySelectorAll("span")].some((s) =>
            norm(s.textContent).includes("保存权限")
          );
        for (const label of document.querySelectorAll("label")) {
          if (!label.textContent.includes("不允许")) continue;
          const inp = label.querySelector('input[value="0"]');
          if (!inp || (inp.type !== "checkbox" && inp.type !== "radio"))
            continue;
          let a = label;
          for (let i = 0; i < 28 && a; i++) {
            if (hasSaveTitleIn(a)) return true;
            a = a.parentElement;
          }
        }
        return false;
      },
      { timeout: 30000 }
    );
    const saved = await page.evaluate(() => {
      const norm = (t) => String(t).replace(/\s+/g, "").trim();
      const hasSaveTitleIn = (root) =>
        [...root.querySelectorAll("span")].some((s) =>
          norm(s.textContent).includes("保存权限")
        );
      for (const label of document.querySelectorAll("label")) {
        if (!label.textContent.includes("不允许")) continue;
        const inp = label.querySelector('input[value="0"]');
        if (!inp || (inp.type !== "checkbox" && inp.type !== "radio")) continue;
        let a = label;
        for (let i = 0; i < 28 && a; i++) {
          if (hasSaveTitleIn(a)) {
            label.click();
            return true;
          }
          a = a.parentElement;
        }
      }
      return false;
    });
    if (!saved) throw new Error("未找到保存权限-不允许");

    // 引导浮层（如「视频预览功能」）会挡住后续点击，先关掉
    await dismissDyGuideModals(page);

    // 自定义封面（可选）：支持同时设置 3:4 竖版封面与 4:3 横版封面
    const coverPath = data.data && data.data.coverPath;
    const horizontalCoverPath = data.data && data.data.horizontalCoverPath;
    if (coverPath || horizontalCoverPath) {
      await uploadDyCustomCover(page, coverPath, horizontalCoverPath);
      await dismissDyGuideModals(page);
    }

    // 自主声明入口在视频转码完成后才出现，必须在点击发布前完成
    await selectDyCreativeStatementWithRetry(page, data);

    // 合集挂载（可选，#84）：找不到、同名歧义或回读不一致时中止发布，绝不静默发错
    const collectionName = normalizeCollectionName(data.data && data.data.collection);
    if (collectionName) {
      await selectDyVideoCollection(page, collectionName);
    }

    const verifyLocation = await selectVideoLocation(page, "抖音", data.data?.address);
    // 挂车未确认成功时必须进入同一失败分支，不能继续发布无商品的视频。
    const productLink = resolveVideoLinkOption("抖音", data.publishOptions);
    if (productLink.enabled) await attachDyProductLink(page, productLink);

    // 发布前最后一道闸：复核简介未重复/未残缺（中间步骤可能动过编辑器状态），
    // 复核不过自动重填一轮，仍不过则中止——绝不带重复/空简介点发布
    await verifyDyDescriptionBeforePublish(page, text, data);

    if (isDraftMode && verifyLocation) {
      await saveDyLocationDraft(page, data, window, event, verifyLocation);
      return;
    }
    if (verifyLocation) await verifyLocation();
    const urlBefore = readPageUrl(page);
    const textBefore = await readPageText(page);
    const publishClickedAt = Date.now();
    let excludedIds = [];
    if (nativeSchedule) {
      excludedIds = await readExistingDyWorkIds(page, window, data.useragent);
      await assertDyNativeSchedule(page, data.nativeScheduleAt);
      markNativeScheduleSubmitting(data);
      nativeSubmitAttempted = true;
    }
    await clickDyPublish(page, isDraftMode);
    if (nativeSchedule) {
      const verified = await verifyDyNativeScheduled(page, text.title, data.nativeScheduleAt, { excludedIds });
      console.log(`[publish] 抖音原生定时 verified=${verified}，目标时间=${data.nativeScheduleAt}`);
      await replyNativeScheduleOutcome({ page, data, window, event, verified,
        message: verified ? "抖音平台已确认原生定时排期" : "已提交抖音原生定时，尚未核验到后台排期记录，请人工核对后再重试" });
      return;
    }
    // 抖音网页端没有草稿箱：点击成功 ≠ 草稿已留底，回执必须如实标注（P1-4）
    console.log(
      isDraftMode
        ? "✅ 抖音已点击存草稿（网页端无草稿箱，未能核验）"
        : "✅ 抖音视频上传成功"
    );
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      textBefore,
      isDraftMode,
      successMessage: isDraftMode
        ? "已点击存草稿（抖音网页端无草稿箱，无法核验）"
        : "上传成功",
      extraPayload: isDraftMode ? { draftUnverified: true } : {},
      // 直接发布：url_changed/toast 信号可能为假（实证平台不受理也跳转），
      // 命中成功信号后必须经作品列表核验才算真成功
      verifyPublishOutcome: isDraftMode
        ? undefined
        : () => verifyDyPublishLanded(page, text.title, { sinceMs: publishClickedAt }),
    });
  } catch (e) {
    const detail = (e && e.message) || String(e);
    if (nativeSchedule && nativeSubmitAttempted) {
      await replyNativeScheduleOutcome({ page, data, window, event, verified: false,
        message: `抖音排期提交结果不明，请到平台核对后再重试：${detail.slice(0, 200)}` });
      return;
    }
    console.error("❌ 上传失败", e);
    if (
      isPageClosedError(e) &&
      window &&
      typeof window.isDestroyed === "function" &&
      window.isDestroyed()
    ) {
      return;
    }
    const extraPayload = {};
    if (e && e.loginRequired) extraPayload.loginRequired = true;
    if (e && e.noRetry) extraPayload.noRetry = true;
    if (e && e.effectiveTitle) extraPayload.effectiveTitle = e.effectiveTitle;
    if (e && e.titleTruncated) extraPayload.titleTruncated = true;
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: detail.length > 200 ? `${detail.slice(0, 200)}…` : detail,
      extraPayload,
      // 抖音发布失败后窗口是否关闭沿用原行为（上游统一处理）
      closeWindow: false,
    });
  }
}

import {
  isCollectionPlaceholder,
  normalizeCollectionName,
} from "../../../shared/videoCollection.js";

// 本函数由 Puppeteer 独立序列化。只认视频表单内有明确标签的选择器，
// 绝不点击顶部“合集”导航，也不借用其他字段的浮层。
export function bjhPickerStep(action, target) {
  const clean = (s) => String(s || "").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
  const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const fields = Array.from(document.querySelectorAll(
    ".pages-videoV2-index, .video-main-container"
  )).flatMap(root => Array.from(root.querySelectorAll(
    'select, [role="combobox"], input[placeholder*="合集"]'
  )));
  const controls = fields.filter((el, i) => {
    if (fields.indexOf(el) !== i) return false;
    if (!visible(el) || el.closest("nav, header, a, [role=navigation]")) return false;
    const row = el.closest(".cheetah-form-item, .form-item, .form-inner-wrap");
    const label = row && row.querySelector("label, .form-label");
    return [el.getAttribute("aria-label"), el.getAttribute("placeholder"),
      el.labels?.[0]?.textContent, label?.textContent].some(text =>
      /^(?:请选择|选择|加入|添加)?(?:视频)?合集[:：]?$/.test(clean(text))
    );
  });
  if (!controls.length) return { pending: true };
  if (controls.length !== 1) return { error: "视频编辑页存在多个合集选择器" };
  const field = controls[0];
  if (field.matches(":disabled, [aria-disabled=true]")) return { error: "合集选择器不可用" };
  const native = field.tagName === "SELECT";
  if (action === "read") {
    const item = native ? field.options[field.selectedIndex] :
      field.closest(".cheetah-select")?.querySelector(".cheetah-select-selection-item");
    const selected = item ? item.textContent : (field.readOnly ? field.value : field.getAttribute("aria-valuetext"));
    return { selected: clean(selected) };
  }
  if (action === "open") {
    if (!native && field.getAttribute("aria-expanded") !== "true") {
      field.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      if (field.getAttribute("aria-expanded") !== "true") field.click();
    }
    return { ok: true };
  }

  const id = field.getAttribute("aria-controls") || field.getAttribute("aria-owns");
  const list = native ? field : id && document.getElementById(id);
  if (!list || (!native && !visible(list))) return { pending: true };
  const options = native ? Array.from(field.options) :
    Array.from(list.querySelectorAll('[role="option"]')).filter(visible);
  if (!options.length || list.getAttribute("aria-busy") === "true") return { pending: true };
  if (options.some(el => Number(el.getAttribute("aria-setsize")) > options.length)) {
    return { error: "合集列表未完整加载，无法排除重名" };
  }
  const optionText = el => {
    const title = el.querySelector(".cheetah-select-item-option-content");
    return (title || el).textContent || "";
  };
  const matches = options.filter(el => clean(optionText(el)) === target);
  if (matches.length > 1) return { error: "存在同名合集，无法唯一选择" };
  if (!matches.length) return { pending: true };
  const match = matches[0];
  // 首行只用于拦截歧义，绝不作为选择依据。
  if (options.some(el => el !== match && clean(optionText(el).trim().split(/[\r\n]/, 1)[0]) === target)) {
    return { error: "另一合集首行与目标同名，无法唯一选择" };
  }
  if (match.matches(":disabled, [aria-disabled=true]")) return { error: "目标合集不可用" };
  if (native) {
    field.selectedIndex = match.index;
    for (const name of ["input", "change"]) field.dispatchEvent(new Event(name, { bubbles: true }));
  } else {
    match.click();
  }
  return { ok: true };
}

export async function selectBjhCollection(page, data) {
  const d = data?.data || {};
  const target = normalizeCollectionName(d.collection || d.collectionName || data?.collection || data?.collectionName);
  if (!target) return;
  const fail = message => {
    const error = new Error("百家号合集：" + message);
    error.noRetry = true;
    throw error;
  };
  if (isCollectionPlaceholder(target)) fail("请填写已有合集完整名称");
  async function step(action) {
    const result = await page.evaluate(bjhPickerStep, action, target);
    if (result.error) fail(result.error);
    return result;
  }
  async function verify() {
    if ((await step("read")).selected !== target) fail("提交前回读不一致，已中止");
  }
  for (let i = 0; ; i++) {
    if ((await step("open")).ok) break;
    if (i === 9) fail("当前视频编辑页未提供合集选择器，不能用发布后的合集管理页代替");
    await page.waitForTimeout(200);
  }
  for (let i = 0; i < 25; i++) {
    if ((await step("choose")).ok) {
      for (let j = 0; j < 15; j++) {
        await page.waitForTimeout(200);
        if ((await step("read")).selected === target) {
          console.log("[bjh] 已选择合集，完整名称回读一致");
          return verify;
        }
      }
      fail("选择后回读不一致，已中止");
    }
    await page.waitForTimeout(200);
  }
  fail("未找到完整名称匹配的可选合集，请检查账号和合集名称");
}

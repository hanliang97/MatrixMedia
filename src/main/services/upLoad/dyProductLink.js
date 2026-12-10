import { validateDouyinProductUrl } from "../../../shared/productLinkInput.js";

// 基于需求方截图及 PR #31 提供的真实 HTML，兼容没有 ARIA role 的 Semi Select。
// 只使用已证实的稳定类/字段关系；仍需实机验收，不把弹窗关闭当作添加成功。
export function dyProductLinkDom(request) {
  const norm = (value) => String(value || "").replace(/\s+/g, "");
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
      if (node.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  const all = (root) => Array.from(root.querySelectorAll("*")).filter(visible);
  const classes = (el) => String(el.getAttribute("class") || "").split(/\s+/);
  const isSemiSelect = (el) => classes(el).includes("semi-select");
  const within = (el, root) => {
    for (let node = el; node; node = node.parentElement) if (node === root) return true;
    return false;
  };
  const text = (el) => el.tagName === "SELECT" && el.selectedOptions && el.selectedOptions.length === 1
    ? norm(el.selectedOptions[0].textContent) : norm(el.innerText || el.textContent);
  const leaves = (root, predicate) => all(root).filter((el) =>
    predicate(text(el)) && !Array.from(el.children).some((child) => visible(child) && predicate(text(child)))
  );
  const exact = (root, label) => leaves(root, (value) => value === norm(label));
  const only = (items, label) => {
    if (items.length !== 1) throw new Error(`抖音挂车：${label}必须唯一，实际 ${items.length} 个`);
    return items[0];
  };
  const inputs = (placeholder) => Array.from(document.querySelectorAll("input, textarea"))
    .filter((el) => visible(el) && el.getAttribute("placeholder") === placeholder);
  const errorTitles = exact(document, "未搜索到对应商品");
  if (errorTitles.length) {
    const reason = text(errorTitles[0].parentElement).slice(0, 180);
    throw new Error(`抖音挂车失败：${reason || "未搜索到对应商品"}`);
  }
  const usable = (el, boundary) => {
    for (let node = el; node; node = node.parentElement) {
      if (node.disabled || node.getAttribute("aria-disabled") === "true") return false;
      // 客户 HTML 的添加链接是 span，仅通过此类表示禁用，不带 disabled 属性。
      if (classes(node).some((name) => name === "semi-select-disabled" || name.startsWith("cart-mybtn-disable-"))) return false;
      if (node === boundary) break;
    }
    return true;
  };
  const containing = (start, predicate, label) => {
    for (let node = start.parentElement; node && node !== document.body; node = node.parentElement) {
      if (predicate(node)) return node;
    }
    throw new Error(`抖音挂车：无法确认${label}的范围`);
  };
  const write = (el, value) => {
    if (!usable(el, document.body) || el.readOnly) throw new Error("抖音挂车：输入框不可编辑");
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (el.value !== value) throw new Error("抖音挂车：输入值未保留");
  };
  const cleanStart = () => {
    if (inputs("请输入商品短标题").length) throw new Error("抖音挂车：存在未处理的商品编辑弹窗");
    if (leaves(document, (value) => /^已添加商品[（(][1-9]\d*[）)]$/.test(value)).length) {
      throw new Error("抖音挂车：页面已有商品，请先清理后重试，避免重复或误认旧商品");
    }
  };
  const edit = () => {
    const candidates = inputs("请输入商品短标题");
    if (!candidates.length) return null;
    const input = only(candidates, "商品短标题输入框");
    const root = containing(input, (node) => exact(node, "编辑商品").length === 1 &&
      exact(node, "完成编辑").length === 1, "编辑商品弹窗");
    if (text(root).length > 1500) throw new Error("抖音挂车：编辑商品范围过大");
    const titleLabel = only(exact(root, "商品原标题"), "商品原标题标签");
    let productTitle = "";
    for (let node = titleLabel.parentElement; node && node !== root; node = node.parentElement) {
      const value = text(node);
      if (/商品图片|商品短标题|完成编辑/.test(value)) break;
      const remainder = value.replace(/^商品原标题/, "");
      if (remainder && remainder !== value && remainder.length <= 500) {
        productTitle = remainder;
        break;
      }
    }
    if (!productTitle) throw new Error("抖音挂车：无法读取本次商品原标题");
    return { input, root, productTitle, button: only(exact(root, "完成编辑"), "完成编辑按钮") };
  };
  const controls = (root) => all(root).filter((el) => el.tagName === "SELECT" ||
    el.getAttribute("role") === "combobox" || ["listbox", "menu"].includes(el.getAttribute("aria-haspopup")) || isSemiSelect(el));
  // 「添加标签」分区内的全部下拉。平台会在同一分区并排多个标签下拉
  // （位置 / 影视演艺 / 购物车…），挂车只使用带「购物车」选项的那一个。
  const tagControls = () => {
    const label = only(exact(document, "添加标签"), "添加标签字段");
    const row = containing(label, (node) => controls(node).length > 0, "添加标签下拉行");
    return { label, row, found: controls(row) };
  };
  const checkTagControl = (label, row, control) => {
    const rects = [label, control].map((el) => el.getBoundingClientRect());
    if (text(row).length > 600) throw new Error("抖音挂车：添加标签范围过大");
    if (isSemiSelect(control)) {
      // 实际页面中标题和内容是兄弟分区，可上下排列，不能强制矩形在同一水平行。
      const child = only(Array.from(row.children).filter((el) =>
        classes(el).some((name) => name.startsWith("content-child-"))), "添加标签内容分区");
      if (!classes(row).some((name) => name.startsWith("content-")) ||
          !within(control, child) || within(label, child) || exact(row, "添加标签").length !== 1) {
        throw new Error("抖音挂车：无法确认 Semi 下拉属于添加标签分区");
      }
    } else if (Math.min(...rects.map((rect) => rect.bottom)) <= Math.max(...rects.map((rect) => rect.top))) {
      throw new Error("抖音挂车：无法确认添加标签与下拉控件在同一行");
    }
    if (!usable(control, row)) throw new Error("抖音挂车：添加标签下拉不可用");
  };
  // Semi 下拉展开后的选项弹层渲染在 body 下；用「序号 + id + 文案」识别本次点击新出现的那个
  const listboxes = () => all(document).filter((el) => el.getAttribute("role") === "listbox")
    .map((el, index) => ({ el, key: `${index}:${el.getAttribute("id") || ""}:${text(el).slice(0, 200)}` }));
  if (request.action === "prepareCart") {
    cleanStart();
    if (inputs("粘贴商品链接").length) return { ready: true, selected: true };
    const { label, row, found } = tagControls();
    if (found.length > 1) return { ready: true, multi: found.length };
    const control = only(found, "添加标签语义下拉控件");
    checkTagControl(label, row, control);
    if (control.tagName === "SELECT") {
      const option = only(Array.from(control.options).filter((el) => text(el) === "购物车"), "购物车原生选项");
      if (option.disabled) throw new Error("抖音挂车：购物车选项不可用");
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(control, option.value);
      control.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return { ready: true, native: true };
    }
    const popupId = control.getAttribute("aria-controls") || control.getAttribute("aria-owns") || "";
    if (/\s/.test(popupId)) throw new Error("抖音挂车：添加标签关联多个弹出层");
    const semi = isSemiSelect(control);
    if (semi && all(document).some((el) => el.getAttribute("data-code") === "-10" && text(el) === "购物车")) {
      throw new Error("抖音挂车：购物车已可见但缺少链接输入，请确认页面状态");
    }
    control.click();
    return { ready: true, popupId, semi };
  }
  if (request.action === "openTagOptions") {
    // 多个下拉时逐个展开找购物车：index 为本次尝试的下拉序号
    const { label, row, found } = tagControls();
    const control = found[request.index];
    if (found.length !== request.multi || !control) {
      throw new Error("抖音挂车：添加标签下拉数量在操作期间发生变化");
    }
    checkTagControl(label, row, control);
    const before = listboxes().map(({ key }) => key);
    control.click();
    return { ready: true, before };
  }
  if (request.action === "pickTagCart") {
    const current = listboxes();
    const opened = (request.before.length ? current.filter(({ key }) => !request.before.includes(key)) : current)
      .map(({ el }) => el);
    if (!opened.length) return { ready: false };
    const popup = only(opened, "添加标签选项弹出层");
    const options = all(popup).filter((el) => el.getAttribute("role") === "option" && text(el) === "购物车");
    // popup: 弹层已展开但没有购物车选项，调用方关掉它再试下一个下拉
    if (!options.length) return { ready: false, popup: true };
    const option = only(options, "可见购物车语义选项");
    if (!usable(option, popup)) throw new Error("抖音挂车：购物车选项不可用");
    option.click();
    return { ready: true };
  }
  if (request.action === "closeTagOptions") {
    const control = tagControls().found[request.index];
    // Semi 下拉再点一次收起；收不起也不影响下一个下拉的识别（按新出现的弹层判断）
    if (control) control.click();
    return { ready: true };
  }
  if (request.action === "chooseCart") {
    if (request.semi && !request.popupId) {
      // 已验证并展开的 Semi 字段：只接受新出现、非选中值容器中的明确购物车代码。
      const options = all(document).filter((el) => el.getAttribute("data-code") === "-10" &&
        classes(el).includes("select-dropdown-option-video") && text(el) === "购物车" &&
        !all(document).some((control) => isSemiSelect(control) && within(el, control)));
      if (!options.length) return { ready: false };
      const option = only(options, "Semi 购物车选项");
      if (!usable(option, document.body)) throw new Error("抖音挂车：购物车选项不可用");
      option.click();
      return { ready: true };
    }
    const popups = request.popupId
      ? [document.getElementById(request.popupId)].filter((el) => el && visible(el))
      : all(document).filter((el) => ["listbox", "menu"].includes(el.getAttribute("role")));
    if (!popups.length) return { ready: false };
    const popup = only(popups, "添加标签选项弹出层");
    const options = all(popup).filter((el) => ["option", "menuitem"].includes(el.getAttribute("role")) && text(el) === "购物车");
    if (!options.length) return { ready: false };
    const option = only(options, "可见购物车语义选项");
    if (!usable(option, popup)) throw new Error("抖音挂车：购物车选项不可用");
    option.click();
    return { ready: true };
  }
  if (["inspectCart", "fillLink", "addLink"].includes(request.action)) {
    if (inputs("请输入商品短标题").length) throw new Error("抖音挂车：存在未处理的商品编辑弹窗");
    if (request.action === "fillLink") cleanStart();
    const candidates = inputs("粘贴商品链接");
    if (request.action === "inspectCart" && !candidates.length) return { ready: false };
    const input = only(candidates, "购物车商品链接输入框");
    const row = containing(input, (node) => exact(node, "购物车").length === 1 &&
      exact(node, "添加链接").length === 1, "购物车链接行");
    if (text(row).length > 600) throw new Error("抖音挂车：购物车链接行范围过大");
    const button = only(exact(row, "添加链接"), "添加链接按钮");
    const cart = only(exact(row, "购物车"), "购物车选项");
    const semiControls = all(row).filter(isSemiSelect);
    if (semiControls.length) {
      // 分区内可能并排多个标签下拉，选中值显示「购物车」的那个才是挂车用的
      const control = only(semiControls.filter((el) => text(el) === "购物车"), "购物车 Semi 下拉控件");
      const anchor = only(all(document).filter((el) => el.getAttribute("id") === "douyin_creator_pc_anchor_jump"), "购物车链接容器");
      if (!within(cart, control) || cart.getAttribute("data-code") !== "-10" ||
          anchor.parentElement !== control.parentElement || !within(input, anchor) || !within(button, anchor)) {
        throw new Error("抖音挂车：购物车代码或链接容器不匹配");
      }
    }
    const rects = [input, cart, button].map((el) => el.getBoundingClientRect());
    if (Math.min(...rects.map((rect) => rect.bottom)) <= Math.max(...rects.map((rect) => rect.top))) {
      throw new Error("抖音挂车：购物车选项、链接输入与添加按钮不在同一行");
    }
    if (request.action === "inspectCart") return { ready: true };
    if (request.action === "fillLink") {
      write(input, request.value);
      return { ready: true };
    }
    if (input.value !== request.value) throw new Error("抖音挂车：提交前商品链接发生变化");
    if (!usable(button, row)) return { ready: false };
    button.click();
    return { ready: true };
  }
  if (["inspectEdit", "fillTitle", "completeEdit"].includes(request.action)) {
    const modal = edit();
    if (!modal) return { ready: false };
    if (request.action === "inspectEdit") return { ready: true, productTitle: modal.productTitle };
    if (modal.productTitle !== request.productTitle) throw new Error("抖音挂车：编辑中的商品发生变化");
    if (request.action === "fillTitle") {
      write(modal.input, request.shortTitle);
      return { ready: true };
    }
    if (modal.input.value !== request.shortTitle) throw new Error("抖音挂车：商品短标题未保留");
    if (!usable(modal.button, modal.root)) return { ready: false };
    modal.button.click();
    return { ready: true };
  }
  if (request.action === "verifyCard") {
    if (inputs("请输入商品短标题").length) return { ready: false };
    const headings = leaves(document, (value) => /^已添加商品[（(]\d+[）)]$/.test(value));
    if (!headings.length) return { ready: false };
    const heading = only(headings, "已添加商品计数");
    if (!/^已添加商品[（(]1[）)]$/.test(text(heading))) throw new Error("抖音挂车：添加后的商品数量不是 1");
    const titles = exact(document, request.productTitle);
    if (!titles.length) return { ready: false };
    const title = only(titles, "添加后的本次商品原标题");
    const shortText = norm(request.shortTitle);
    const card = containing(title, (node) => exact(node, "编辑").length === 1 &&
      exact(node, "移除").length === 1, "已添加商品卡片");
    const shortTitles = leaves(card, (value) => /^短标题[:：]/.test(value));
    const shortTitle = only(shortTitles, "已添加商品短标题");
    if (text(shortTitle).replace(/^短标题[:：]/, "") !== shortText) throw new Error("抖音挂车：添加后的商品短标题不匹配");
    return { ready: true, productTitle: request.productTitle };
  }
  throw new Error("抖音挂车：未知页面操作");
}

async function waitForStep(page, request, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    // evaluate 的任何错误（含平台业务错误）直接向上传播，禁止吞错后继续发布。
    const result = await page.evaluate(dyProductLinkDom, request);
    if (result && result.ready) return result;
    await page.waitForTimeout(250);
  } while (Date.now() < deadline);
  throw new Error(`抖音挂车：等待 ${request.action} 超时，已停止发布`);
}

// 「添加标签」下并排多个下拉时，逐个展开找「购物车」选项并选中
async function chooseCartFromTagControls(page, multi, timeoutMs) {
  for (let index = 0; index < multi; index++) {
    const { before } = await page.evaluate(dyProductLinkDom, { action: "openTagOptions", index, multi });
    const deadline = Date.now() + timeoutMs;
    let picked = false;
    do {
      const result = await page.evaluate(dyProductLinkDom, { action: "pickTagCart", before });
      if (result.ready) { picked = true; break; }
      if (result.popup) break;
      await page.waitForTimeout(250);
    } while (Date.now() < deadline);
    if (picked) return;
    await page.evaluate(dyProductLinkDom, { action: "closeTagOptions", index });
    await page.waitForTimeout(250);
  }
  throw new Error(`抖音挂车：添加标签的 ${multi} 个下拉中均未找到购物车选项`);
}

export async function attachDyProductLink(page, link, options = {}) {
  if (!link || link.enabled === false || link.enabled == null) return { attached: false };
  if (link.enabled !== true || link.type !== "product") throw new Error("抖音挂车：链接配置类型不正确");
  const checked = validateDouyinProductUrl(link.value);
  if (!checked.ok) throw new Error(`抖音挂车：${checked.error}`);
  const shortTitle = typeof link.shortTitle === "string" ? link.shortTitle.trim() : "";
  if (!shortTitle || Array.from(shortTitle).length > 10 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(link.shortTitle)) {
    throw new Error("抖音挂车：商品短标题必填，长度须为 1–10 个字符且不能换行");
  }
  const timeoutMs = options.timeoutMs == null ? 30000 : options.timeoutMs;
  const cart = await page.evaluate(dyProductLinkDom, { action: "prepareCart" });
  if (!cart.selected) {
    if (cart.multi) await chooseCartFromTagControls(page, cart.multi, timeoutMs);
    else if (!cart.native) await waitForStep(page, { action: "chooseCart", popupId: cart.popupId, semi: cart.semi }, timeoutMs);
    await waitForStep(page, { action: "inspectCart" }, timeoutMs);
  }
  await page.evaluate(dyProductLinkDom, { action: "fillLink", value: checked.value });
  await waitForStep(page, { action: "addLink", value: checked.value }, timeoutMs);
  const { productTitle } = await waitForStep(page, { action: "inspectEdit" }, timeoutMs);
  await page.evaluate(dyProductLinkDom, { action: "fillTitle", productTitle, shortTitle });
  await waitForStep(page, { action: "completeEdit", productTitle, shortTitle }, timeoutMs);
  await waitForStep(page, { action: "verifyCard", productTitle, shortTitle }, timeoutMs);
  return { attached: true, productTitle, shortTitle };
}

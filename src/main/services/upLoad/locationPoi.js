import { WAIT_SELECTOR_APPEAR_MS, waitStepOrPageClose } from "./uploadTimeouts.js";
import { normalizeForCompare } from "./textReadback.js";
import { validateVideoLocation } from "../../../shared/videoLocation.js";

export function resolveUniquePoi(candidates, keyword) {
  const expected = normalizeForCompare(keyword);
  const matches = candidates.filter((item) => expected && normalizeForCompare(item.name) === expected);
  if (matches.length === 1) return { ok: true, candidate: matches[0] };
  return {
    ok: false,
    error: matches.length
      ? `地点「${keyword}」有多个精确匹配结果，请指定更准确的地点或地区`
      : `未找到地点「${keyword}」的精确匹配结果`,
  };
}

// Puppeteer 会单独序列化此函数。页面操作只用局部变量，搜索词作为参数传入。
export function locationDom({ platform, action, index, expected, keyword, candidate }) {
  const root = () => {
    const app = document.querySelector("wujie-app.wujie_iframe");
    return app && app.shadowRoot ? app.shadowRoot : document;
  };
  const visible = (element) => {
    if (!element || !element.getClientRects().length) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
      if (node.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  const norm = (value) => String(value || "").replace(/[\s\u200b-\u200d]+/g, "").trim();
  const setValue = (input, value) => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    input.focus();
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const text = (el) => String(el?.innerText || el?.textContent || "").trim();
  const all = (scope, selector) => scope ? [...scope.querySelectorAll(selector)].filter(visible) : [];
  const only = (nodes) => nodes.length === 1 ? nodes[0] : null;
  const enabled = (el) => el && !el.disabled && !el.closest('[aria-disabled="true"],.ant-select-disabled,.ant-select-item-option-disabled,.semi-select-disabled');
  const matches = (el, value) => norm(text(el)) === norm(value);
  const linkedId = (input) => input?.getAttribute("aria-controls") || input?.getAttribute("aria-owns");
  const dyOptions = '[role="option"],.semi-select-option,.select-dropdown-option-video';
  const dyLists = () => {
    const lists = all(document, '[role="listbox"],.semi-select-option-list,.select-dropdown,.semi-select-option-list-wrapper')
      .filter((list) => list.querySelector(dyOptions));
    return lists.filter((list) => !lists.some((child) => child !== list && list.contains(child)));
  };
  const dyRows = (list) => {
    const rows = all(list, dyOptions);
    return rows.filter((row) => !rows.some((parent) => parent !== row && parent.contains(row)));
  };
  const dyContent = () => {
    const label = only(all(document, "span,div,label").filter((el) => matches(el, "添加标签") &&
      ![...el.children].some((child) => visible(child) && matches(child, "添加标签"))));
    for (let row = label?.parentElement; row && row !== document.body; row = row.parentElement) {
      if (![...row.classList].some((c) => c.startsWith("content-"))) continue;
      const area = only([...row.children].filter((el) => [...el.classList].some((c) => c.startsWith("content-child-"))));
      if (area && !area.contains(label)) return area;
    }
    return null;
  };
  const ksRow = () => only(all(document, 'div[class*="_edit-form-item"]').filter((el) =>
    norm(text(el)).includes("添加地点") && el.querySelector(".ant-cascader")
  ));
  const ksSelect = () => only(all(ksRow(), ".ant-select:not(.ant-cascader)"));
  const card = () => only(all(root(), ".position-display-wrap"));

  if (action === "tag") {
    const controls = all(dyContent(), ".semi-select,select").filter(enabled);
    const positions = controls.filter((el) => matches(el.tagName === "SELECT" ? el.selectedOptions[0] : el, "位置"));
    if (positions.length === 1) return "ready";
    if (positions.length > 1) throw new Error("抖音位置类型下拉不唯一");
    const control = controls[index];
    if (!control) return controls.length ? "end" : false;
    if (control.tagName === "SELECT") {
      const option = only([...control.options].filter((el) => !el.disabled && matches(el, "位置")));
      if (!option) return "next";
      control.value = option.value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
      return "ready";
    }
    if (dyLists().length) return false;
    control.click();
    return "opened";
  }
  if (action === "tagOption") {
    const control = all(dyContent(), ".semi-select,select").filter(enabled)[index];
    if (!control) return false;
    const id = linkedId(control);
    const popup = id ? document.getElementById(id) : only(dyLists());
    if (!visible(popup)) return false;
    const options = dyRows(popup);
    if (!options.length) return false;
    const found = options.filter((el) => matches(el, "位置"));
    if (!found.length) {
      control.click();
      return "next";
    }
    if (!enabled(only(found))) throw new Error("抖音位置类型选项不唯一或不可用");
    found[0].click();
    return "ready";
  }
  if (action === "openRegion") {
    const control = only(all(ksRow(), ".ant-select.ant-cascader"));
    if (!enabled(control)) return false;
    if (!expected && (all(control, ".ant-select-selection-item").some((el) => text(el)) ||
        enabled(ksSelect()?.querySelector("input:not([readonly])")))) return "ready";
    const trigger = control.querySelector(".ant-select-selector") || control;
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    trigger.click();
    return "opened";
  }
  if (action === "region") {
    // 当前级的菜单与上级并存，直辖市可能连续两级同名。
    const menus = all(document, ".ant-cascader-menu");
    const options = all(menus[index], ".ant-cascader-menu-item").filter(enabled);
    if (!options.length) return false;
    // 菜单可能先显示加载项，再异步填入地区。未命中时沿用外层有界等待。
    const candidates = expected ? options.filter((el) => matches(el, expected)) : options;
    if (!candidates.length) return false;
    if (candidates.length > 1) throw new Error("快手地区不唯一，请填写 省/市/区|地点名称");
    candidates[0].click();
    return true;
  }
  if (action === "openCard") {
    const el = card();
    if (!el) return false;
    el.click();
    return true;
  }

  const search = () => {
    if (platform === "ks") return only(all(ksSelect(), "input.ant-select-selection-search-input:not([readonly])"));
    if (platform === "dy") return only(all(dyContent(),
      '#douyin_creator_pc_anchor_jump .semi-select-filterable input,input[placeholder*="位置"],input[placeholder*="地点"]'));
    return only(all(root(), 'input[placeholder="搜索附近位置"]'));
  };
  if (action === "openSearch") {
    // 抖音的「输入地理位置」是选择框提示；展开后才挂载真正的 input。
    if (search()) return true;
    const filter = only(all(dyContent(), "#douyin_creator_pc_anchor_jump .semi-select-filterable"));
    if (!enabled(filter) || !matches(filter, "输入地理位置")) return false;
    filter.click();
    return true;
  }
  if (action === "domestic") {
    // 抖音默认只搜「本地」，异地 POI 需在位置控件内切换到「国内」。
    const anchor = dyContent()?.querySelector("#douyin_creator_pc_anchor_jump");
    if (!anchor?.querySelector(".semi-select-filterable")) return true;
    const tabs = all(anchor, '[class^="tab-"]');
    if (!tabs.length) return false;
    const tab = only(tabs);
    const target = only(all(tab, "view,div,span").filter((el) => matches(el, "国内") && ![...el.children].some((child) => matches(child, "国内"))));
    if (!enabled(target)) throw new Error("抖音国内位置范围不唯一或不可用");
    target.click();
    return true;
  }
  const popups = () => {
    if (platform === "sph") return all(root(), ".common-option-list-wrap")
      .filter((el) => el.querySelector(".location-item-info"));
    const input = search();
    const id = linkedId(input);
    if (id) {
      const list = document.getElementById(id);
      // Ant 的 aria-controls 指向零尺寸辅助列表，实际候选在同一弹层内的兄弟节点。
      const scope = platform === "ks" ? list?.closest(".ant-select-dropdown") : list;
      return visible(scope) ? [scope] : [];
    }
    if (platform === "dy") return dyLists();
    return all(ksSelect(), ".ant-select-dropdown");
  };
  const read = (el) => {
    const lines = text(el).split(/\n+/);
    const name = text(el.querySelector(".poi-item-title,.location-name,.name")) || lines[0];
    const address = text(el.querySelector(".poi-item-address,.location-address,.address,.desc")) || lines.slice(1).join(" ");
    return { name: name.trim(), address: address.trim() };
  };
  const rows = (popup) => {
    if (platform === "dy") return dyRows(popup);
    if (platform === "ks") return all(popup, ".ant-select-item-option");
    return all(popup, ".option-item").filter((el) => el.querySelector(".location-item-info .name"));
  };
  if (action === "type") {
    const input = search();
    if (!enabled(input) || input.readOnly) return false;
    setValue(input, keyword);
    return input.value === keyword;
  }
  if (action === "focusNearby") {
    const input = search();
    if (!enabled(input) || input.readOnly) return false;
    input.focus();
    return root().activeElement === input && !input.value;
  }
  if (action === "searchNearby") {
    const input = search();
    if (!enabled(input) || input.value !== keyword) return false;
    const button = only(all(input.closest(".location-filter-wrap"), "button.weui-desktop-search__btn"));
    if (enabled(button) && !button.form && button.querySelector(".weui-desktop-icon__search")) button.click();
    return true;
  }
  if (action === "readback") {
    // 只读已选择的值；检索词、仍展开的选项及相似名称不是选中凭证。
    if (popups().some((el) => rows(el).length)) return false;
    let selected;
    if (platform === "ks") {
      selected = only(all(ksSelect(), ".ant-select-selection-item"));
    } else if (platform === "sph") {
      selected = card();
      if (!selected) return false;
      if (!selected.querySelector(".yes-icon svg")) {
        // 新版关闭下拉后不再保留对勾，要求表单和视频预览都显示所选地点。
        const preview = only(all(root(), ".feed-extra .position"));
        if (!preview || !matches(preview, candidate.name)) return false;
        selected = only(all(selected, ".place .location-name"));
      }
    } else {
      const content = dyContent();
      const area = content?.querySelector("#douyin_creator_pc_anchor_jump") || content;
      selected = only(all(area, ".poi-item-title,.location-name,.name,.semi-select-selection-text")
        .filter((el) => matches(el, candidate.name) && !el.closest('[role="option"]')));
      if (selected) selected = selected.parentElement;
      else if (area !== content) selected = area;
    }
    if (!visible(selected)) return false;
    const value = read(selected);
    return norm(value.name) === norm(candidate.name) &&
      (!candidate.address || !value.address || norm(value.address) === norm(candidate.address));
  }
  const lists = popups();
  const items = lists.length === 1 ? rows(lists[0]) : [];
  if (action === "snapshot") return items.map(read);
  if (action === "empty") return lists.length <= 1 && !items.length;
  if (action === "candidates") {
    if (lists.length !== 1 || norm(search()?.value) !== norm(keyword)) return [];
    return items.map(read);
  }
  if (action === "pick") {
    if (norm(search()?.value) !== norm(candidate.name)) return false;
    const target = only(items.filter((el) => norm(read(el).name) === norm(candidate.name)));
    if (!enabled(target) || norm(read(target).address) !== norm(candidate.address)) return false;
    if (platform === "ks") {
      for (const type of ["mousedown", "mouseup"]) {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 }));
      }
    }
    target.click();
    return true;
  }
  throw new Error("未知地点操作");
}

export async function selectLocationPoi(page, platform, value) {
  const normalized = validateVideoLocation(platform, value);
  if (!normalized.ok) throw new Error(normalized.error);
  if (!normalized.value) return { selected: false, skipped: true };
  const parts = normalized.value.split("|");
  const keyword = parts.pop();
  const region = parts.length ? parts[0].split("/") : [];
  const code = { 抖音: "dy", 快手: "ks", 视频号: "sph" }[platform];
  const run = (action, args) => page.evaluate(locationDom, { platform: code, action, ...args });
  const wait = async (test, error) => {
    const deadline = Date.now() + Math.min(WAIT_SELECTOR_APPEAR_MS, 15000);
    do {
      const result = await test();
      if (result) return result;
      await waitStepOrPageClose(page, 250);
    } while (Date.now() < deadline);
    throw new Error(platform + error);
  };

  if (code === "dy") {
    for (let index = 0; ; index++) {
      let status = await wait(() => run("tag", { index }), "添加标签控件未出现");
      if (status === "end") throw new Error("抖音添加标签中未找到位置选项");
      if (status === "opened") {
        status = await wait(() => run("tagOption", { index }), "标签选项未出现或不唯一");
      }
      if (status === "ready") break;
    }
    await wait(() => run("openSearch"), "地点搜索入口不可用");
  } else if (code === "ks") {
    const status = await wait(() => run("openRegion", { expected: region[0] }), "地区选择框不可用");
    if (status === "opened") {
      for (let index = 0; index < Math.max(1, region.length); index++) {
        await wait(() => run("region", { index, expected: region[index] }), "地区未匹配，请核对 省/市/区|地点名称");
      }
    }
  } else {
    await wait(() => run("openCard"), "位置卡片不唯一或不可用");
  }

  await wait(() => run("type", { keyword: "" }), "地点搜索框不可用");
  if (code === "dy") {
    await wait(() => run("domestic"), "地点搜索范围未出现");
    await wait(() => run("type", { keyword: "" }), "地点搜索框不可用");
  }
  if (code !== "dy") await wait(() => run("empty"), "未能清空旧地点候选列表");
  // 抖音空搜索会展示推荐列表；旧列表未更新时，即使有唯一同名项也不能点击。
  const previous = code === "dy" ? await run("snapshot") : [];
  if (code === "sph") {
    if (!await run("focusNearby")) throw new Error("视频号地点搜索框未聚焦");
    await page.keyboard.type(keyword, { delay: 60 });
    if (!await run("searchNearby", { keyword })) throw new Error("视频号地点搜索词未生效");
  } else if (!await run("type", { keyword })) {
    throw new Error(platform + "地点搜索框写入失败");
  }
  const candidates = await wait(async () => {
    const items = await run("candidates", { keyword });
    if (previous.length && JSON.stringify(items) === JSON.stringify(previous)) return false;
    return items.some((item) => normalizeForCompare(item.name) === normalizeForCompare(keyword)) && items;
  }, `没有返回地点「${keyword}」的精确候选`);
  const match = resolveUniquePoi(candidates, keyword);
  if (!match.ok) throw new Error(match.error);
  const { candidate } = match;
  if (!await run("pick", { candidate })) throw new Error(platform + "地点候选列表变化，未能唯一选择目标");
  await wait(() => run("readback", { candidate }), `未回读确认地点「${candidate.name}」`);
  console.log(`[${code}] 已选择地点并回读确认：${candidate.name}`);
  return { selected: true, name: candidate.name };
}

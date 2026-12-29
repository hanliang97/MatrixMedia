"use strict";

// 在上传页执行。每步重新查找控件，避免沿用 React / Wujie 重绘前的旧句柄。
// 只操作位置字段、它的下拉和位置弹层；不点击页面级的「确定」或「发布」按钮。
export function videoLocationInPage({ platform, step, target, expected }) {
  const shadow = document.querySelector("wujie-app.wujie_iframe")?.shadowRoot;
  const sph = platform === "视频号";
  if (sph && !shadow) return null;
  const root = sph ? shadow : document;
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const text = (el) => norm(el?.innerText || el?.textContent);
  const visible = (el) => el && el.isConnected && el.getClientRects().length &&
    getComputedStyle(el).visibility !== "hidden" &&
    !el.closest('[aria-hidden="true"],[hidden]');
  const all = (node, selector) => node ? Array.from(node.querySelectorAll(selector)).filter(visible) : [];
  // 视频号外层登录遮罩和影子树内的验证弹窗均可能覆盖编辑器，不能穿透后继续输入。
  const loginRequired = () => sph && [root, document].some((node) =>
    all(node, '[role="dialog"],[aria-modal="true"],.weui-desktop-dialog,.ant-modal,[class*="login" i],[class*="qrcode" i]')
      .some((el) => /登录已过期|请.*登录|重新登录|账号登录|可登录的视频号|扫码|扫一扫|验证码|身份验证|安全验证|请选择视频号/.test(text(el))));
  if (loginRequired()) {
    throw new Error("视频号需先完成登录或验证，已停止位置操作");
  }
  const unobstructed = (el) => {
    if (!sph) return;
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (el.closest(".refresh-coords") || !el.contains(el.getRootNode().elementFromPoint(x, y)) ||
      (root.contains(el) && document.elementFromPoint(x, y) !== root.host)) {
      throw new Error("视频号位置控件被遮挡或已失效");
    }
  };
  // 快手可能在上传后才弹手机验证，绝不在遮罩后面选择地点或继续提交。
  if (platform === "快手") {
    const dialogs = all(root, '[role="dialog"],.ant-modal,.ant-modal-wrap,[aria-modal="true"]');
    const blockingFrame = all(root, "iframe").some((frame) => {
      const box = frame.getBoundingClientRect();
      return box.width > 250 && box.height > 150 &&
        (frame.closest('[role="dialog"],.ant-modal-wrap,[aria-modal="true"]') ||
          getComputedStyle(frame).position === "fixed");
    });
    if (blockingFrame || dialogs.some((d) => /手机(?:号码?)?验证|获取验证码|安全验证|身份验证|请完成验证/.test(text(d)))) {
      throw new Error("请先在快手窗口完成验证，已中止位置提交");
    }
  }
  const only = (nodes, label) => {
    if (nodes.length > 1) throw new Error("无法唯一定位" + label);
    return nodes[0];
  };
  const inner = (nodes) => nodes.filter((a) => !nodes.some((b) => a !== b && a.contains(b)));
  const click = (el) => {
    if (!visible(el) || el.closest('[disabled],[aria-disabled="true"],.ant-select-disabled,.semi-select-disabled,.semi-select-option-disabled') ||
      /^(?:立即|定时|确认)?(?:发布|发表|发送|提交|保存草稿|存草稿)$/.test(text(el))) {
      throw new Error("位置控件不可操作");
    }
    el.scrollIntoView({ block: "nearest" });
    unobstructed(el);
    // Ant Design Select 在 mousedown 打开；只有 click 时不会出现候选。
    if (el.matches(".ant-select-selector")) {
      // 程序触发的 mousedown 不会替浏览器转移焦点；快手续编时地区数据在聚焦后异步加载。
      el.querySelector('input:not([disabled])')?.focus();
      const opts = { bubbles: true, cancelable: true, view: window, button: 0 };
      // page.evaluate 只传函数自身，打包器为对象展开生成的外部辅助函数不会进入页面。
      el.dispatchEvent(new MouseEvent("mousedown", Object.assign({ buttons: 1 }, opts)));
      el.dispatchEvent(new MouseEvent("mouseup", opts));
    }
    el.click();
    return true;
  };
  const locationLabel = /^(?:添加位置|添加地点|所在位置|地理位置|位置|地点|选择位置|选择地点|输入地理位置|不显示位置|不展示位置)[：:]?$/;
  const inputHint = /位置|地点|详细地址|地理信息|商户|地标/;
  const fieldSelector = '.ant-form-item,[class*="edit-form-item"],.form-item,.weui-desktop-form__control-group,[class*="location-wrap"],[class*="location-container"],[class*="poi-container"],.place';
  const regions = all(root, fieldSelector).filter((row) =>
    /^(添加位置|添加地点|所在位置|地理位置|位置|地点)/.test(text(row)) ||
    (platform === "视频号" && row.matches(".place") && row.querySelector(".location-name")) ||
    all(row, "input[placeholder]").some((input) => inputHint.test(input.placeholder))
  );
  const position = sph && only(all(root, ".form-item-body .post-position-wrap"), "视频号位置栏");
  if (position && !/^位置[：:]?$/.test(text(position.closest(".form-item")?.querySelector(".label")))) {
    throw new Error("无法确认视频号位置标签");
  }
  const filter = position && only(all(position, ":scope > .location-filter-wrap"), "视频号地点搜索层");
  let field = position || only(inner(regions), "位置表单项");
  const labels = () => inner(all(root, "label,span,div,button,p").filter((el) => locationLabel.test(text(el))));
  const selects = '.semi-select,.ant-select:not(.ant-cascader),.weui-desktop-select,.place,[role="combobox"]:not(input),[class*="poi-select"],[class*="location-select"]';
  const scoped = all(root, selects).filter((el) =>
    /位置|地点|详细地址/.test(text(el)) || all(el, "input[placeholder]").some((input) => inputHint.test(input.placeholder))
  );
  // 抖音“添加标签”一行有两个下拉框。左边显示类型“位置”，右边才是地点搜索。
  const dy = platform === "抖音";
  if (dy && !field) {
    const tag = only(all(root, ".semi-select-selection-text .select-dropdown-option-video")
      .filter((el) => text(el) === "位置"), "抖音位置标签");
    const kind = tag?.closest(".semi-select");
    for (let row = kind?.parentElement, i = 0; row && i < 5; row = row.parentElement, i++) {
      const search = all(row, ".semi-select-filterable").filter((el) => el !== kind);
      if (search.length) {
        field = only(search, "抖音位置搜索");
        break;
      }
    }
    if (!field && kind) {
      field = only(scoped.filter((el) => el.matches(".semi-select-filterable") &&
        /输入地理位置|搜索位置/.test(text(el))), "抖音位置搜索");
      if (!field) return false;
    }
  }
  if (!field) field = only(inner(scoped), "位置选择器");
  if (!field) {
    const anchor = only(labels().filter((el) => !el.closest('[role="option"],.location-item')), "位置标签");
    for (let item = anchor, depth = 0; item && depth < 4; depth++, item = item.parentElement) {
      if (text(item).length > 250) break;
      if (all(item, selects + ',input,.location-name,[class*="poi-name"]').length) {
        field = item;
        break;
      }
    }
    if (!field) field = anchor;
  }
  const layerRoot = shadow && root === shadow ? [shadow, document] : [document];
  const layers = (selector) => layerRoot.flatMap((node) => all(node, selector));
  const drop = '.semi-select-option-list,.semi-select-option-list-wrapper,.ant-select-dropdown:not(.ant-select-dropdown-hidden),[role="listbox"],.location-list,[class*="poi-list"],[class*="location-list"],[class*="location-dropdown"]';
  if (sph && layers('.weui-desktop-dialog,[role="dialog"],.ant-modal-content').some((d) =>
    /拍摄时间和地点|拍摄地点|拍摄位置/.test(text(d)))) throw new Error("拍摄地点弹窗不能代替作品位置");
  const dialogs = layers('.location-dialog,.location-popup,.location-panel,[class*="poi-popup"],[class*="location-search"],[role="dialog"],.weui-desktop-dialog')
    .filter((el) => /位置|地点|详细地址/.test(text(el)) ||
      all(el, "input[placeholder]").some((input) => inputHint.test(input.placeholder)));
  const dialog = only(inner(dialogs), "位置弹层");
  const scope = dialog || field;
  const detailSelect = () => only(inner(all(field, selects).filter((el) =>
    !el.closest('.ant-cascader') && !el.querySelector('.ant-cascader'))), "地点下拉框");
  const region = all(field, ".ant-cascader")[0];
  if (step === "open") {
    if (!field) return false;
    if (position) {
      if (filter) return true;
      // 已经加载地点时点名称，让点击冒泡到位置栏。未加载时只点外框，避开刷新定位链接。
      const display = only(all(position, ":scope > .position-display"), "视频号位置入口");
      const place = display?.querySelector(".position-display-wrap .place .location-name");
      if (place) {
        place.scrollIntoView({ block: "center" });
        unobstructed(place);
        // 仅对已确认的地点名模拟用户按下与抬起，避免误触“重新定位”。
        for (const type of ["mouseover", "mousedown", "mouseup"]) {
          place.dispatchEvent(new MouseEvent(type, { view: window, bubbles: true, cancelable: true, button: 0 }));
        }
        return all(position, ":scope > .location-filter-wrap").length ? true : click(place);
      }
      return display?.querySelector(".input-location") ? click(display) : false;
    }
    if (platform === "快手" && region && !all(region, ".ant-select-selection-item").length) {
      click(region.querySelector(".ant-select-selector") || region);
      return "region";
    }
    const control = detailSelect() || all(field, 'input[placeholder]').find((el) => inputHint.test(el.placeholder)) || field;
    if (control === field && !locationLabel.test(text(control)) && !control.matches(selects)) {
      const trigger = only(inner(all(field, "span,div,button").filter((el) =>
        /^(添加位置|添加地点|选择位置|选择地点|不显示位置|输入地理位置)$/.test(text(el)))), "位置入口");
      return trigger ? click(trigger) : false;
    }
    return click(control.querySelector(".ant-select-selector") || control);
  }
  if (step === "region") {
    const level = expected?.level || 0;
    if (!region) return false;
    const opener = region.querySelector("input");
    // 只跟随本表单地区框所控制的弹层，页面还有其他级联控件时不能取全局末列。
    if (level && all(region, ".ant-select-selection-item").length &&
      !region.classList.contains("ant-select-open") && opener?.getAttribute("aria-expanded") !== "true") {
      return true;
    }
    const id = opener?.getAttribute("aria-controls") || opener?.getAttribute("aria-owns");
    const linked = id && document.getElementById(id);
    const panel = ".ant-cascader-dropdown,.ant-select-dropdown,.ant-cascader-menus";
    const owner = linked && (linked.closest(panel) || linked);
    const menus = layers(".ant-cascader-menu").filter((menu) =>
      !menu.closest(".ant-select-dropdown-hidden,.ant-cascader-dropdown-hidden") &&
      (!owner || owner.contains(menu) || menu.contains(owner)));
    if (!owner && new Set(menus.map((menu) => menu.closest(panel) || menu)).size > 1) {
      if (id) return false;
      throw new Error("无法唯一定位所在地区菜单");
    }
    // 异步级联会在原菜单上加载数百毫秒。上一列已操作，不能按固定延时重复点击。
    const menu = menus[level];
    if (!menu || menu.closest('[aria-busy="true"]') ||
      all(menu, ".ant-cascader-menu-item-loading,.ant-spin-spinning").length) return false;
    if (level >= 4) throw new Error("无法唯一确定地区");
    const options = all(menu, ".ant-cascader-menu-item").filter((el) =>
      !el.matches('.ant-cascader-menu-item-disabled,[disabled],[aria-disabled="true"]'));
    if (!options.length) return false;
    const part = (s) => norm(s).replace(/[省市区县]$/, "");
    const matches = options.filter((el) => {
      const label = text(el.querySelector(".ant-cascader-menu-item-content") || el);
      return target.areas.some((area) => part(label) === part(area));
    });
    const choice = only(matches, "所在地区") || (!target.areas.length && options.length === 1 && options[0]);
    if (!choice) throw new Error("地区不匹配，请指定当前账号可选的省/市/区");
    if (menus.length > level + 1) {
      if (!choice.classList.contains("ant-cascader-menu-item-active") && choice.getAttribute("aria-expanded") !== "true") {
        throw new Error("地区菜单已变化");
      }
    } else {
      click(choice);
    }
    return "region";
  }
  if (step === "detail") {
    const select = detailSelect();
    if (!select || select.classList.contains("ant-select-disabled")) return false;
    return click(select.querySelector(".ant-select-selector") || select);
  }

  const ownerId = (el) => el?.getAttribute("aria-controls") || el?.getAttribute("aria-owns");
  const selectId = dy ? ownerId(field) : null;
  const dyPopover = selectId ? document.getElementById(selectId)?.closest(".semi-popover-content") : null;
  const inputs = position ? all(filter, 'input[placeholder="搜索附近位置"]:not([disabled]):not([readonly])') : layers('input:not([type="hidden"]):not([disabled]):not([readonly])')
    .filter((el) => !el.closest(".ant-cascader") &&
      (scope?.contains(el) || dyPopover?.contains(el) || (el.closest(drop) && inputHint.test(el.placeholder))) &&
      (inputHint.test(el.placeholder) || /搜索|请输入/.test(el.placeholder) ||
        el.matches('[role="combobox"],.ant-select-selection-search-input,.semi-select-input') || (dy && el.matches(".semi-input") && field?.contains(el))));
  const listId = (inputs.length === 1 && ownerId(inputs[0])) || selectId;
  const owned = listId && only(layerRoot.map((node) => node.getElementById(listId)).filter(Boolean), "位置输入框关联列表");
  const filterable = dy && inputs.length === 1 && inputs[0].closest(".semi-select-filterable");
  const opt = position ? ".location-item" : '.semi-select-option,.ant-select-item-option,.location-item,[class*="poi-item"],[class*="location-item"],[class*="location-option"],[role="option"]';
  let range = null, rangeList = null;
  if (position && filter) {
    // 「附近」推荐可能保留到搜索完成，不能用未刷新的列表证明已响应关键词。
    const before = JSON.stringify(all(filter, opt).map((el) => [text(el), el.getAttribute("data-poi-id")]));
    if (step === "search") range = { nearby: before };
    else if (step !== "typed" && expected?.nearby === before) return null;
  }
  if (filterable && step !== "read") {
    // 搜索、回读列表和点选必须属于相同的地点菜单。无关联 ID 只认带专属范围栏的弹层。
    const linked = owned?.closest?.(".semi-popover-content");
    if (selectId && listId !== selectId && !(linked && linked === dyPopover)) {
      throw new Error("位置输入框与下拉框关联不一致");
    }
    const panels = layers(".semi-popover-content");
    const panel = listId ? linked : only(panels.filter((el) =>
      all(el, '[class*="item-container-"]').length), "抖音位置菜单");
    if (!panel && (expected?.domestic || (!listId && panels.length))) return null;
    if (panel) {
      const tabs = all(panel, '[class*="item-text-"],[role="tab"]').filter((el) => text(el) === "国内");
      const tab = only(inner(tabs), "国内位置范围");
      if (!tab && (expected?.domestic || all(panel, '[class*="item-container-"]').length)) return null;
      if (tab) {
        if (!tab.className.includes("item-text-selected") && tab.getAttribute("aria-selected") !== "true") {
          if (step !== "search" || expected?.domestic) return null;
          click(tab);
          return "changed";
        }
        rangeList = owned || only(all(panel, ".semi-select-option-list"), "国内地点列表") || panel;
        const before = JSON.stringify(all(rangeList, '.semi-select-option,[role="option"],.semi-select-option-empty')
          .map((el) => [text(el), el.getAttribute("data-poi-id")]));
        if (step === "search") range = { domestic: true, before };
        // 防抖或网络慢时，本地旧项可能一直留在列表中；无新证据时不点击。
        else if (before === expected?.before) return null;
      }
    }
  }
  if (step === "search") {
    const input = only(inputs, "地点搜索框");
    if (!input) return false;
    if (position) {
      input.scrollIntoView({ block: "nearest" });
      unobstructed(input);
    }
    input.focus();
    if (position) {
      if (loginRequired()) throw new Error("视频号需先完成登录或验证");
      unobstructed(input);
      if (root.activeElement !== input) throw new Error("视频号地点搜索框未获焦点");
      input.select();
      return range;
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setValue.call(input, target.name);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: target.name, inputType: "insertText" }));
    return range || true;
  }
  if (step === "typed") {
    const input = only(inputs, "视频号地点搜索框");
    if (!position || !input || root.activeElement !== input || input.value !== target.name) {
      throw new Error("视频号地点搜索词未完整输入");
    }
    unobstructed(input);
    // 中文输入法上屏不一定产生 keyup，只通知地点输入框，不发回车。
    input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: Array.from(target.name).pop() }));
    return true;
  }

  // 快手 Ant Select 的 0×0 listbox 只含无障碍镜像，点击它不会选中地点。
  // 只在地址输入框所属的可见下拉里读真实选项，不混入镜像或别的表单下拉。
  const ks = platform === "快手";
  const options = ks ? ".ant-select-item-option" : opt;
  const popup = position ? filter : rangeList || only(inner(layers(ks ? ".ant-select-dropdown:not(.ant-select-dropdown-hidden)" : dy ? drop + ",.semi-popover-content" : drop)
    .filter((el) => !el.closest(".ant-cascader-dropdown") && all(el, options).length &&
      (!dy || el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0) &&
      (listId ? owned && (el.contains(owned) || owned.contains(el)) :
        !sph || scope?.contains(el) || el.closest('.location-list,[class*="poi-list"],[class*="location-list"],[class*="location-dropdown"]')))), "地点候选列表");
  if (step === "read") {
    const closed = dy && field?.matches(".semi-select-filterable") && !inputs.length &&
      field.getAttribute("aria-expanded") !== "true" && !listId;
    if (!field || (popup && !closed) || dialog) return null;
    const box = position && only(all(position, ":scope > .position-display > .input-location,:scope > .position-display > .position-display-wrap > .place"), "视频号地点回显");
    if (position && (!box || all(box, ".placeholder").length)) return null;
    const selected = all(box || field, '.location-name,[class*="poi-name"],[class*="location-name"],.ant-select-selection-item,.semi-select-selection-text,.semi-select-selection,.selected-location,[data-poi-id]')
      .filter((node) => !node.closest(".ant-cascader,input,[role=option]"));
    const current = only(inner(selected), "已选地点") || box;
    if (!current) return null;
    const name = current === box ? norm(Array.from(box.childNodes).filter((n) => n.nodeType === 3)
      .map((n) => n.nodeValue).join("")) : norm(current.innerText?.split("\n")[0] || current.title || text(current));
    if (position) {
      const previews = all(root, '.media-full-screen-wrap .feed-extra .position,[class*="preview"] .location-name,[class*="preview"] .position-name')
        .filter((el) => !el.closest(".form-item,.location-filter-wrap"));
      if (!name || previews.some((el) => text(el) !== name)) return null;
    }
    return {
      name,
      detail: current === box ? "" : norm(current.innerText?.split("\n").slice(1).join(" ")),
      id: current.getAttribute("data-poi-id") || "",
    };
  }
  const input = only(inputs, "地点搜索框");
  if (!input || norm(input.value) !== target.name) return null;
  const list = position || ks || listId ? popup : popup || dialog || scope;
  if (!list || list.closest('[aria-busy="true"]') || all(list, '[aria-busy="true"],.ant-spin-spinning,.semi-spin-spinning').length) return null;
  if (dy && all(list, ".semi-select-option-empty").length) return [];
  if (position && !all(list, options).length &&
      /暂无数据|没有找到|无搜索结果|未找到相关|暂无相关|没有搜索到/.test(text(list))) return [];
  const nodes = inner(all(list, options).filter((el) =>
    !el.closest('[aria-disabled="true"],.ant-select-item-option-disabled,.semi-select-option-disabled') &&
    !/^(?:不显示位置|不展示位置|无位置|暂无数据|搜索中|加载中)$/.test(text(el))));
  if (!nodes.length) return null;
  const rows = nodes.map((el) => {
    const content = el.querySelector(".ant-select-item-option-content,.semi-select-option-text") || el;
    const lines = (content.innerText || "").split("\n").map(norm).filter(Boolean);
    const title = all(content, '.location-item-info > .name,.location-name,[class*="poi-name"],[class*="location-name"],[class*="title"]')[0];
    const name = text(title) || lines[0] || "";
    return { name, detail: norm(text(content).slice(name.length)), id: el.getAttribute("data-poi-id") || "" };
  });
  // rc-virtual-list 只把当前窗口附近的行挂到 DOM，同一行用它在列表中的纵坐标识别。
  const viewport = ks && list.querySelector(".rc-virtual-list-holder");
  if (step === "scroll") {
    if (!viewport || !viewport.clientHeight) return false;
    viewport.scrollTop = expected.top;
    return true;
  }
  if (step === "frame") {
    if (!viewport || viewport.scrollHeight <= viewport.clientHeight) return { rows };
    const base = viewport.getBoundingClientRect().top - viewport.scrollTop;
    return {
      rows, top: viewport.scrollTop, height: viewport.clientHeight, total: viewport.scrollHeight,
      offsets: nodes.map((item) => {
        const box = item.getBoundingClientRect();
        return [Math.round(box.top - base), Math.round(box.height)];
      }),
    };
  }
  if (step === "list") return rows;
  if (step === "pick") {
    if (JSON.stringify(rows) !== expected.rows) throw new Error("地点候选已变化，请重试");
    const selected = nodes[expected.index];
    if (position && (selected.closest("button,a,.refresh-coords") ||
        selected.querySelector("button,a,input"))) throw new Error("视频号候选含其他操作");
    return click(selected);
  }
  throw new Error("未知位置操作");
}

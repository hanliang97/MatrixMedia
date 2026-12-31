"use strict";

// 只用本地 HTML。VIDEO_TEST_CHROME 指向 Chrome/Edge，不访问平台和账号。
require("@babel/register")({
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
const puppeteer = require("puppeteer-core");
const { selectVideoLocation } = require("../src/main/services/upLoad/selectVideoLocation");
const { videoLocationInPage } = require("../src/main/services/upLoad/videoLocationDom");

async function setup(page, platform, mode) {
  await page.setContent('<div class="ant-select">添加合集</div><input placeholder="搜索歌曲"><input placeholder="输入发货地点"><button>发布</button>');
  await page.evaluate(({ platform, mode }) => {
    window.touched = [];
    document.querySelector("button").onclick = () => window.touched.push("publish");
    document.querySelector(".ant-select").onclick = () => window.touched.push("unrelated");
    document.querySelector('[placeholder="输入发货地点"]').oninput = () => window.touched.push("unrelated");
    let root = document.body;
    const ks = platform === "快手", sph = platform === "视频号";
    if (sph) {
      const host = document.createElement("wujie-app");
      host.className = "wujie_iframe";
      root.appendChild(host);
      root = host.attachShadow({ mode: "open" });
    }
    const row = document.createElement("div");
    row.className = ks ? "_edit-form-item_1" : sph ? "form-item" : "location-wrap";
    row.innerHTML = ks ? '<label>添加地点</label><div class="ant-select ant-cascader"><div class="ant-select-selector">请选择所在地区</div></div>' :
      sph ? "<label>位置</label>" : "<label>添加位置</label>";
    const control = document.createElement("div");
    control.className = ks ? "ant-select ant-select-disabled" : sph ? "place" : "semi-select";
    control.innerHTML = ks ? '<span class="ant-select-selector">请输入视频详细地址</span>' :
      sph ? '<span>不显示位置</span>' : '<span>输入地理位置</span>';
    row.appendChild(control);
    root.appendChild(row);
    if (ks) {
      const region = row.querySelector(".ant-cascader");
      region.onmousedown = () => {
        const menu = document.createElement("ul");
        menu.className = "ant-cascader-menu";
        menu.innerHTML = '<li class="ant-cascader-menu-item">广州市</li><li class="ant-cascader-menu-item">深圳市</li>';
        menu.onclick = (e) => {
          window.touched.push(e.target.textContent);
          region.innerHTML = '<span class="ant-select-selection-item">' + e.target.textContent + "</span>";
          control.classList.remove("ant-select-disabled");
          menu.remove();
        };
        if (mode === "slow-region") {
          region.insertAdjacentHTML("beforeend", '<input readonly aria-controls="ks-regions">');
          const panel = document.createElement("div");
          panel.id = "ks-regions";
          panel.className = "ant-cascader-dropdown";
          panel.innerHTML = '<ul class="ant-cascader-menu">' +
            '<li class="ant-cascader-menu-item" aria-disabled="true">广东</li>' +
            '<li class="ant-cascader-menu-item ant-cascader-menu-item-expand">广东省</li></ul>';
          root.appendChild(panel);
          const other = document.createElement("ul");
          other.className = "ant-cascader-menu";
          other.innerHTML = '<li class="ant-cascader-menu-item">广东省</li>';
          other.onclick = () => window.touched.push("unrelated");
          root.appendChild(other);
          panel.querySelector("ul").onclick = (e) => {
            window.touched.push(e.target.textContent);
            setTimeout(() => panel.appendChild(menu), 850);
          };
          menu.addEventListener("click", () => { panel.remove(); other.remove(); });
          return;
        }
        root.appendChild(menu);
      };
    }
    const trigger = ks ? "onmousedown" : "onclick";
    control[trigger] = () => {
      control[trigger] = null;
      const input = document.createElement("input");
      input.placeholder = ks ? "请输入视频详细地址" : "搜索位置";
      control.appendChild(input);
      const list = document.createElement("div");
      list.className = ks ? "ant-select-dropdown" : sph ? "location-list" : "semi-select-option-list";
      root.appendChild(list);
      if (ks) {
        input.setAttribute("aria-controls", "ks-list");
        const mirror = document.createElement("div");
        mirror.id = "ks-list";
        mirror.setAttribute("role", "listbox");
        mirror.style = "height:0;width:0;overflow:hidden";
        mirror.innerHTML = '<div role="option">错误的镜像项</div><div role="option">天河公园</div>';
        mirror.onclick = () => window.touched.push("mirror");
        list.appendChild(mirror);
      }
      input.oninput = () => {
        const choices = [
          ["天河公园北门", "广东省广州市天河区"],
          ["天河公园", "广东省深圳市南山区"],
          ["天河公园", "广东省广州市天河区"],
        ];
        if (mode === "duplicate") choices.push(choices[2]);
        setTimeout(() => choices.forEach(([name, detail], id) => {
          const item = document.createElement("div");
          item.className = ks ? "ant-select-item-option" : sph ? "location-item" : "semi-select-option";
          item.innerHTML = "<div>" + name + "</div><div>" + detail + "</div>";
          item.dataset.poiId = id;
          item.onclick = () => {
            window.touched.push("option_" + id);
            list.remove();
            const selected = document.createElement("span");
            selected.className = ks ? "ant-select-selection-item" : sph ? "location-name" : "semi-select-selection-text";
            selected.dataset.poiId = id;
            selected.textContent = mode === "wrong" ? "回读不一致" : name;
            control.replaceChildren(selected);
          };
          list.appendChild(item);
        }), 30);
      };
    };
  }, { platform, mode });
}

// 复用快手表单和 0×0 无障碍镜像，只替换详细地址的搜索结果。
// 20 项、每项 66px、视口 256px。任一时刻只有可视区附近的行在 DOM 中。
async function setupKsVirtual(page, mode) {
  await setup(page, "快手");
  await page.evaluate((mode) => {
    const control = document.querySelector('[class*="edit-form-item"] .ant-select:not(.ant-cascader)');
    control.addEventListener("mousedown", () => {
      const input = control.querySelector("input");
      const mirror = document.getElementById(input.getAttribute("aria-controls"));
      const list = mirror.closest(".ant-select-dropdown");
      input.oninput = () => {
        const holder = document.createElement("div");
        holder.className = "rc-virtual-list-holder";
        holder.style.cssText = "height:256px;overflow:hidden;position:relative;width:420px";
        holder.innerHTML = '<div style="height:1320px;position:relative;overflow:hidden">' +
          '<div class="rc-virtual-list-holder-inner" style="display:flex;flex-direction:column"></div></div>';
        list.appendChild(holder);
        const inner = holder.querySelector(".rc-virtual-list-holder-inner");
        const stats = window.ksVirtual = { first: 0, end: false, renders: 0, mirror: mirror.offsetHeight };
        function draw() {
          const first = Math.floor(holder.scrollTop / 66);
          const end = Math.min(20, Math.ceil((holder.scrollTop + holder.clientHeight) / 66) + 1);
          if (!stats.renders++) stats.first = end - first;
          if (end === 20) stats.end = true;
          inner.style.transform = "translateY(" + (first * 66) + "px)";
          inner.replaceChildren();
          for (let i = first; i < end; i++) {
            // 首尾重名项无 ID 且明细相同，不能按文案去重；第 14 行在末屏又会被卸载。
            const exact = mode === "duplicate" ? i === 0 || i === 19 : i === 14 && mode !== "missing";
            const name = exact ? "天河公园" : "天河公园北门" + i;
            const district = mode === "district" ? "越秀区" : "天河区";
            const item = document.createElement("div");
            item.className = "ant-select-item ant-select-item-option";
            item.style.height = "66px";
            item.innerHTML = '<div class="ant-select-item-option-content"><div>' + name +
              "</div><div>广东省广州市" + district + "</div></div>";
            item.onclick = () => {
              window.touched.push("option_" + i);
              list.remove();
              control.innerHTML = '<span class="ant-select-selection-item">' + name +
                (mode === "wrong" ? "<br>广东省广州市越秀区" : "") + "</span>";
            };
            inner.appendChild(item);
          }
        }
        holder.addEventListener("scroll", () => requestAnimationFrame(draw));
        draw();
      };
    }, { once: true });
  }, mode);
}

async function testKsVirtual(page, address) {
  for (const [mode, failure] of [
    ["lower", null], ["duplicate", /重名/], ["district", /无精确匹配/],
    ["missing", /无精确匹配/], ["wrong", /回读/],
  ]) {
    await setupKsVirtual(page, mode);
    const run = selectVideoLocation(page, "快手", address, 8000);
    if (failure) {
      await assert.rejects(run, (error) => error.noRetry === true && failure.test(error.message), mode);
    } else {
      const verify = await run;
      await verify();
    }
    const { touched, stats } = await page.evaluate(() => ({ touched: window.touched, stats: window.ksVirtual }));
    assert.equal(stats.mirror, 0);
    assert.equal(stats.first, 5);
    assert.ok(stats.end && stats.renders > 1, "须滚动到末屏检查重名：" + mode);
    const picked = mode === "lower" || mode === "wrong";
    assert.deepEqual(touched, picked ? ["广州市", "option_14"] : ["广州市"], mode);
  }
  console.log("快手虚拟列表的跨屏选择、首尾重名、区域不符、未找到与回读错位通过");
}

// 抖音「位置」类型与实际地点为相邻控件。模拟页面重绘后只读回显，不能再次选位置。
async function testDyPositionTag(page, address) {
  await setup(page, "抖音");
  await page.evaluate(() => {
    const row = document.querySelector(".location-wrap");
    row.className = "tag-row";
    row.querySelector("label").textContent = "添加标签";
    const poi = row.querySelector(".semi-select");
    poi.classList.add("semi-select-filterable");
    poi.setAttribute("aria-controls", "dy-poi-options");
    poi.innerHTML = '<span class="semi-select-selection-text semi-select-selection-placeholder">输入地理位置</span>';
    poi.insertAdjacentHTML("beforebegin", '<div class="semi-select"><span class="semi-select-selection-text">' +
      '<span class="select-dropdown-option-video">位置</span></span></div>');
    poi.previousElementSibling.onclick = () => window.touched.push("wrong-type");
    poi.addEventListener("click", () => {
      document.querySelector(".semi-select-option-list").id = "dy-poi-options";
      document.body.insertAdjacentHTML("beforeend", '<div role="listbox"><div role="option">天河公园</div></div>');
    });
  });
  const verify = await selectVideoLocation(page, "抖音", address, 3200);
  await verify();
  await page.evaluate(() => {
    document.body.replaceChildren(document.querySelector(".tag-row").cloneNode(true));
    for (const type of ["click", "input", "change", "submit"]) {
      document.body.addEventListener(type, () => window.touched.push(type));
    }
  });
  const read = () => page.evaluate(videoLocationInPage, { platform: "抖音", step: "read" });
  assert.deepEqual(await read(), { name: "天河公园", detail: "", id: "2" });
  await page.evaluate(() => document.querySelector("[data-poi-id]").remove());
  assert.equal(await read(), null);
  assert.deepEqual(await page.evaluate(() => window.touched), ["option_2"]);
}

// 本地旧项与国内结果同名，空状态不带 option 类，旁边还有无关列表。
async function testDyDomestic(page) {
  for (const mode of ["refresh", "empty", "mixed", "conflict"]) {
    await page.setContent('<div><span>添加标签</span><div class="semi-select"><span class="semi-select-selection-text">' +
      '<span class="select-dropdown-option-video">位置</span></span></div>' +
      '<div class="semi-select semi-select-filterable">输入地理位置</div></div>');
    await page.evaluate((mode) => {
      const seen = window.dySeen = [];
      const field = document.querySelector(".semi-select-filterable");
      field.previousElementSibling.onclick = () => seen.push("wrong-type");
      field.onclick = () => {
        const input = document.createElement("input");
        field.replaceChildren(input);
        input.className = "semi-input";
        if (mode === "mixed") input.setAttribute("aria-controls", "places");
        if (mode === "conflict") {
          field.setAttribute("aria-controls", "places");
          input.setAttribute("aria-controls", "other");
        }
        document.body.insertAdjacentHTML("beforeend",
          '<div class="semi-popover-content"><div class="item-container-X"><span class="item-text-X">国内</span></div>' +
          '<div id="places" class="semi-select-option-list"><div class="semi-select-option" data-poi-id="old">天河公园</div></div></div>' +
          '<div id="other" role="listbox"><div role="option" class="semi-select-option">天河公园</div></div>');
        const tab = document.querySelector(".item-text-X");
        const list = document.getElementById("places");
        const other = document.getElementById("other");
        if (mode === "mixed") other.className = "semi-popover-content semi-select-option-list";
        other.onclick = () => seen.push("wrong-list");
        list.firstElementChild.onclick = () => seen.push("old");
        tab.onclick = () => { seen.push("国内"); tab.classList.add("item-text-selected-X"); };
        input.oninput = () => {
          seen.push(input.value);
          setTimeout(() => {
            if (mode === "empty") {
              list.innerHTML = '<div class="semi-select-option-empty">暂无数据</div>';
              return;
            }
            list.innerHTML = '<div class="semi-select-option" data-poi-id="new">天河公园</div>';
            list.firstElementChild.onclick = () => {
              seen.push("new");
              list.parentElement.remove();
              field.innerHTML = '<span class="semi-select-selection-text" data-poi-id="new">天河公园</span>';
            };
          }, 1550);
        };
      };
    }, mode);
    const run = selectVideoLocation(page, "抖音", "天河公园", 3500);
    const expected = mode === "conflict" ? [] : ["国内", "天河公园"];
    if (mode === "empty" || mode === "conflict") {
      await assert.rejects(run, (err) => err.noRetry && /无精确匹配|关联不一致/.test(err.message));
    } else {
      const verify = await run;
      await verify();
      expected.push("new");
    }
    assert.deepEqual(await page.evaluate(() => window.dySeen), expected, mode);
  }
}

// 视频号位置框按可见布局建模。搜索结果、预览和事件均为本地模拟，不能替代平台实测。
async function testSphPosition(page) {
  for (const mode of ["normal", "login", "mask", "late-login", "focus-login", "stale", "duplicate", "preview", "button"]) {
    await setup(page, "视频号");
    await page.evaluate((mode) => {
      const root = document.querySelector("wujie-app").shadowRoot;
      root.querySelector(".form-item").innerHTML = '<div class="label">位置</div><div class="form-item-body">' +
        '<div class="post-position-wrap"><div class="position-display" style="cursor:pointer">' +
        '<div class="input-location" style="cursor:default"><span class="placeholder">不显示位置</span>' +
        '<a class="refresh-coords">刷新定位</a></div></div>' +
        '<div class="location-filter-wrap" hidden><div class="search-input"><input placeholder="搜索附近位置"></div>' +
        '<div class="location-list"></div></div></div></div>';
      const display = root.querySelector(".position-display");
      const filter = root.querySelector(".location-filter-wrap");
      const input = filter.querySelector("input");
      const log = (event) => window.touched.push(event);
      const login = () => document.body.insertAdjacentHTML("beforeend", '<div role="dialog">没有可登录的视频号</div>');
      if (mode === "login") login();
      if (mode === "focus-login") input.onfocus = login;
      if (mode === "normal") document.body.insertAdjacentHTML("beforeend",
        '<div class="login-status">已登录 退出登录</div>');
      if (mode === "stale") {
        const nearby = filter.querySelector(".location-list");
        nearby.innerHTML = '<div class="location-item">天河公园</div>';
        nearby.onclick = () => log("stale");
      }
      if (mode === "mask") document.body.insertAdjacentHTML("beforeend", '<div style="position:fixed;inset:0;z-index:100"></div>');
      document.body.insertAdjacentHTML("beforeend", '<div class="location-list"><div class="location-item">天河公园</div></div>');
      document.querySelector(".location-list").onclick = () => log("outside");
      root.querySelector(".refresh-coords").onclick = () => log("refresh");
      display.onclick = (e) => {
        log(e.target === display ? "open" : "child");
        filter.hidden = false;
        if (mode === "late-login") login();
      };
      input.oninput = () => { if (input.value === "天河公园") log("input"); };
      input.onkeyup = (e) => {
        if (e.key === "Enter") return log("submit");
        if (input.value !== "天河公园") return;
        log("keyup");
        if (mode === "stale") return;
        const list = filter.querySelector(".location-list");
        for (let i = 0; i < (mode === "duplicate" ? 2 : 1); i++) {
          const row = document.createElement(mode === "button" ? "button" : "div");
          row.className = "location-item";
          row.innerHTML = '<span class="location-name">天河公园</span>';
          list.appendChild(row);
          row.onclick = () => {
            log("pick");
            filter.hidden = true;
            const label = display.querySelector(".placeholder");
            label.className = "location-name";
            label.textContent = "天河公园";
            const preview = document.createElement("div");
            preview.className = "video-preview";
            preview.innerHTML = '<span class="location-name">' +
              (mode === "preview" ? "天河公园北门" : "天河公园") + "</span>";
            root.appendChild(preview);
          };
        }
      };
    }, mode);
    const run = selectVideoLocation(page, "视频号", "天河公园", 1800);
    if (mode === "normal") {
      const verify = await run;
      await verify();
      await page.evaluate(() => {
        const root = document.querySelector("wujie-app").shadowRoot;
        root.querySelector(".video-preview .location-name").textContent = "其他地点";
      });
      await assert.rejects(verify(), /回读/);
    } else {
      const reason = { login: /登录/, "late-login": /登录/, mask: /遮挡/, duplicate: /重名/,
        preview: /回读/, button: /其他操作/, stale: /候选/, "focus-login": /登录/ }[mode];
      await assert.rejects(run, (err) => err.noRetry === true && reason.test(err.message), mode);
    }
    const actions = ["open", "input", "keyup", "pick"];
    const count = { login: 0, mask: 0, "late-login": 1, "focus-login": 1, stale: 3, duplicate: 3, button: 3 }[mode] ?? 4;
    assert.deepEqual(await page.evaluate(() => window.touched), actions.slice(0, count), mode);
  }
  // 登录后已加载地点，名称和描述为相邻行内节点。只凭地点名无法区分两个同名结果。
  for (const mode of ["ambiguous", "district"]) {
    await setup(page, "视频号");
    await page.evaluate(() => {
      const root = document.querySelector("wujie-app").shadowRoot;
      root.querySelector(".form-item").innerHTML = '<div class="label">位置</div><div class="form-item-body">' +
        '<div class="post-position-wrap"><div class="position-display"><div class="position-display-wrap">' +
        '<div class="place"><span class="location-name">原位置</span><a class="refresh-coords">重新定位</a></div></div></div>' +
        '<div class="location-filter-wrap" hidden><div class="search-input"><input placeholder="搜索附近位置" value="旧词"></div>' +
        '<div class="common-option-list-wrap"><div class="option-item"><div class="location-item">不显示位置</div></div></div></div></div></div>';
      root.querySelector(".form-item").insertAdjacentHTML("afterend",
        '<div class="media-full-screen-wrap"><div class="feed-extra"><span class="position">原位置</span></div></div>');
      const label = root.querySelector(".place .location-name");
      const filter = root.querySelector(".location-filter-wrap");
      const input = filter.querySelector("input");
      const list = filter.querySelector(".common-option-list-wrap");
      root.querySelector(".refresh-coords").onclick = () => window.touched.push("refresh");
      list.firstElementChild.onclick = () => window.touched.push("hide");
      label.onclick = () => { window.touched.push("open"); filter.hidden = false; };
      input.oninput = (event) => {
        if (input.value !== "天河公园") return;
        window.touched.push(event.isTrusted ? "keyboard" : "synthetic");
        for (const district of ["越秀区", "天河区"]) {
          list.insertAdjacentHTML("beforeend", '<div class="option-item"><div class="location-item"><div class="location-item-info">' +
            '<span class="name">天河公园</span><span class="desc">广东省广州市' + district + '</span></div></div></div>');
          list.lastElementChild.onclick = () => {
            window.touched.push(district);
            filter.hidden = true;
            label.textContent = root.querySelector(".feed-extra .position").textContent = "天河公园";
          };
        }
      };
    });
    const expected = ["open", "keyboard"];
    if (mode === "ambiguous") {
      await assert.rejects(selectVideoLocation(page, "视频号", "天河公园", 2400), (err) => err.noRetry && /重名/.test(err.message));
    } else {
      const verify = await selectVideoLocation(page, "视频号", "广东省/广州市/天河区|天河公园", 2400);
      expected.push("天河区");
      await verify();
      await page.evaluate(() => {
        document.querySelector("wujie-app").shadowRoot.querySelector(".feed-extra .position").textContent = "天河公园北门";
      });
      await assert.rejects(verify(), (err) => err.noRetry && /回读/.test(err.message));
    }
    assert.deepEqual(await page.evaluate(() => window.touched), expected, mode);
  }
  console.log("视频号位置入口、键盘检索、登录遮挡、重名、危险控件与预览复核通过（离线）");
}

async function main() {
  const executablePath = process.env.VIDEO_TEST_CHROME;
  if (!executablePath) throw new Error("请使用 VIDEO_TEST_CHROME 指定 Chrome 或 Edge");
  const browser = await puppeteer.launch({ executablePath, headless: "new" });
  const address = "广东省/广州市/天河区|天河公园";
  try {
    const page = await browser.newPage();
    const touched = () => page.evaluate(() => window.touched);
    // 快手在上传后弹出平台验证时，既不能操作后方编辑器也不能关闭弹窗。
    for (const html of [
      '<div role="dialog">手机号码验证<button>获取验证码</button></div>',
      '<iframe style="position:fixed;inset:0;width:100%;height:100%"></iframe>',
    ]) {
      await setup(page, "快手");
      await page.evaluate((content) => {
        document.body.insertAdjacentHTML("beforeend", content);
        document.body.addEventListener("click", () => window.touched.push("click"), { once: true });
      }, html);
      await assert.rejects(selectVideoLocation(page, "快手", address, 600),
        (err) => err.noRetry && /验证/.test(err.message));
      assert.deepEqual(await touched(), []);
    }
    console.log("快手：平台验证遮挡时中止，未点击浮层或编辑器");
    await testKsVirtual(page, address);
    await setup(page, "快手", "slow-region");
    const verifyRegion = await selectVideoLocation(page, "快手", address, 3200);
    await verifyRegion();
    assert.deepEqual(await touched(), ["广东省", "广州市", "option_2"]);
    const platforms = process.argv.includes("--ks-only") ? ["快手"] : ["抖音", "快手", "视频号"];
    if (platforms.includes("抖音")) await testDyPositionTag(page, address);
    if (platforms.includes("抖音")) await testDyDomestic(page);
    if (platforms.includes("视频号")) await testSphPosition(page);
    for (const platform of platforms) {
      const choices = platform === "快手" ? ["广州市"] : [];
      await setup(page, platform);
      const verify = await selectVideoLocation(page, platform, address, 3200);
      await verify();
      assert.deepEqual(await touched(), [...choices, "option_2"]);
      await page.evaluate(() => {
        const root = document.querySelector("wujie-app")?.shadowRoot || document;
        root.querySelector("[data-poi-id]").remove();
      });
      await assert.rejects(verify(), /回读/);
      for (const [mode, value, message] of [
        ["duplicate", address, /重名/],
        ["missing", "广州市|不存在的公园", /无精确匹配/],
        ["wrong", address, /回读/],
      ]) {
        await setup(page, platform, mode);
        await assert.rejects(selectVideoLocation(page, platform, value, 3200),
          (err) => err.noRetry === true && message.test(err.message));
        assert.deepEqual(await touched(), mode === "wrong" ? [...choices, "option_2"] : choices);
      }
      console.log(platform + "：按区域消歧、无匹配、同名、错误回读和提交前重绘通过");
    }
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

"use strict";

// node scripts/test-video-location-dom.js，非默认测试。复用 product-links 的控件结构，
// 候选与交互均由本地样例生成。通过 MATRIXMEDIA_TEST_BROWSER_EXECUTABLE 指定 Chromium。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { build } = require("esbuild");
const puppeteer = require("puppeteer-core");

async function loadSelector() {
  const bundle = await build({
    entryPoints: [path.resolve(__dirname, "../src/main/services/upLoad/locationPoi.js")],
    bundle: true, minify: true, write: false, platform: "node", format: "esm",
    footer: { js: "//# sourceURL=locationPoi.min.js" },
    // 缩短反例的轮询超时。保留生产选择流程以及发往 Chromium 的函数。
    plugins: [{
      name: "short-test-timeout",
      setup(builder) {
        builder.onLoad({ filter: /[/\\]uploadTimeouts\.js$/ }, ({ path: file }) => {
          const source = fs.readFileSync(file, "utf8");
          const contents = source.replace(/const WAIT_SELECTOR_APPEAR_MS = [^;]+;/, "const WAIT_SELECTOR_APPEAR_MS = 1500;");
          assert.notEqual(contents, source, "未找到测试超时参数");
          return { contents };
        });
      },
    }],
  });
  const url = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  return (await import(`data:text/javascript;base64,${url}`)).selectLocationPoi;
}

function installFixture(platform, scenario, name) {
  const dy = platform === "抖音";
  const ks = platform === "快手";
  const selectedName = scenario === "wrong" ? name + "东门" : name;
  const clicks = [];
  window.fixtureClicks = clicks;
  const body = document.body;
  const $ = (selector) => body.querySelector(selector);
  let input, list, select;

  if (dy) {
    body.innerHTML = `<div class="content-obt4oA">
      <div class="title-dS7kae"><span>添加标签</span></div>
      <div class="content-child-V0CB7w"><div class="anchor-container-hgj7gj">
        <div class="semi-select" aria-controls="other">无</div>
        <div class="semi-select" aria-controls="type">无</div>
        <div id="douyin_creator_pc_anchor_jump"><div class="semi-select semi-select-filterable" hidden>
          <span class="semi-select-selection-placeholder">输入地理位置</span>
        </div></div>
      </div></div></div>
      <div role="listbox" id="other" hidden><div role="option">影视演艺</div></div>
      <div role="listbox" id="type" hidden><div role="option"><div class="select-dropdown-option-video">位置</div></div></div>
      <div role="listbox" id="results" hidden></div>`;
    for (const trigger of body.querySelectorAll(".semi-select[aria-controls]")) {
      const menu = document.getElementById(trigger.getAttribute("aria-controls"));
      trigger.onclick = () => { menu.hidden = !menu.hidden; };
    }
    const filter = $(".semi-select-filterable");
    input = document.createElement("input");
    input.className = "semi-select-input";
    filter.onclick = () => {
      filter.replaceChildren(input);
      input.focus();
      const tabs = document.createElement("div");
      tabs.className = "tab-test";
      tabs.innerHTML = "<view>本地</view><view>国内</view><view>国际</view>";
      tabs.children[1].onclick = (event) => { event.stopPropagation(); input.dataset.domestic = "1"; };
      setTimeout(() => filter.append(tabs), 70);
    };
    list = $("#results");
    $("#type [role=option]").onclick = () => {
      $("#type").hidden = true;
      $('[aria-controls="type"]').textContent = "位置";
      filter.hidden = false;
    };
    select = () => {
      $("#douyin_creator_pc_anchor_jump").innerHTML = `<span class="poi-item-title">${selectedName}</span>`;
    };
  } else if (ks) {
    body.innerHTML = `<div class="_edit-form-item_1quq7_7"><label>添加地点</label>
      <div class="ant-select ant-cascader"><div class="ant-select-selector">
        <input readonly class="ant-select-selection-search-input" role="combobox" aria-controls="regions">
        <span class="ant-select-selection-item">选择地区</span></div></div>
      <div class="ant-select ant-select-show-search"><div class="ant-select-selector">
        <input disabled class="ant-select-selection-search-input" role="combobox" id="poi"
          aria-controls="poi_list" aria-owns="poi_list" aria-expanded="false"></div></div></div>
      <div id="regions" class="ant-cascader-menus"></div>
      <div class="ant-select-dropdown" hidden id="results">
        <div role="listbox" id="poi_list" style="width:0;height:0;overflow:hidden"></div>
        <div class="rc-virtual-list-holder-inner"></div></div>
      <div class="ant-select-dropdown"><div class="ant-select-item-option">其他菜单</div></div>`;
    const region = ["广东省", "广州市", "天河区"];
    input = $("#poi");
    const menus = $("#regions");
    function openLevel(i) {
      const menu = document.createElement("ul");
      menu.className = "ant-cascader-menu";
      menu.innerHTML = `<li class="ant-cascader-menu-item">${region[i]}</li>`;
      menus.append(menu);
      if (i === 0 && scenario === "success") {
        // 快手可能先挂载地区菜单，再异步填充名称。
        menu.firstChild.textContent = "加载中";
        setTimeout(() => { menu.firstChild.textContent = region[i]; }, 350);
      }
      menu.firstChild.onclick = () => {
        if (i < region.length - 1) return openLevel(i + 1);
        menus.hidden = true;
        $(".ant-cascader .ant-select-selection-item").textContent = region.join(" / ");
        input.disabled = false;
      };
    }
    $(".ant-cascader").onclick = () => openLevel(0);
    list = $(".rc-virtual-list-holder-inner");
    select = () => {
      input.setAttribute("aria-expanded", "false");
      input.value = "";
      input.insertAdjacentHTML("afterend", `<span class="ant-select-selection-item">${selectedName}</span>`);
    };
  } else {
    body.innerHTML = '<wujie-app class="wujie_iframe"></wujie-app>';
    const root = $("wujie-app").attachShadow({ mode: "open" });
    root.innerHTML = `<div class="feed-extra"><div class="position">其他位置</div></div>
      <div class="position-display-wrap">选择地点</div>
      <div class="location-filter-wrap"><input placeholder="搜索附近位置" hidden>
        <button class="weui-desktop-search__btn"><i class="weui-desktop-icon__search"></i></button>
      </div><div class="common-option-list-wrap" hidden></div>`;
    const card = root.querySelector(".position-display-wrap");
    input = root.querySelector("input");
    list = root.querySelector(".common-option-list-wrap");
    card.onclick = () => { input.hidden = false; };
    select = (address) => {
      input.hidden = true;
      card.innerHTML = `<div class="place"><span class="location-name">${name}</span></div>`;
      root.querySelector(".position").textContent = selectedName;
    };
  }

  const popup = ks ? $("#results") : list;
  const populate = () => {
    list.replaceChildren();
    popup.hidden = input.value !== name || (dy && !input.dataset.domestic);
    if (ks) input.setAttribute("aria-expanded", String(!popup.hidden));
    if (popup.hidden) return;
    const locations = [[name + "西门", "西门路"], [name, "中山大道"]];
    if (scenario === "ambiguous") locations.push([name, "花城大道"]);
    for (const [title, address] of locations) {
      const row = document.createElement("div");
      if (dy) row.setAttribute("role", "option");
      if (ks) row.className = "ant-select-item-option";
      if (dy || ks) {
        row.innerHTML = `<div class="poi-item-title">${title}</div><div class="poi-item-address">${address}</div>`;
      } else {
        row.className = "option-item";
        row.innerHTML = `<div class="location-item-info"><div class="name">${title}</div><div class="desc">${address}</div></div>`;
      }
      row.onclick = () => {
        clicks.push([title, address]);
        popup.hidden = true;
        select(address);
      };
      list.append(row);
    }
  };
  if (dy && scenario === "ambiguous") {
    // 切换范围后本地旧列表仍有一条同名项；国内响应稍后返回两条，不得抢点旧项。
    input.oninput = () => {
      if (!input.dataset.domestic) return;
      if (!input.value) {
        popup.hidden = false;
        list.innerHTML = '<div role="option"><div class="poi-item-title"></div></div>';
        list.firstChild.firstChild.textContent = name;
        list.firstChild.onclick = () => clicks.push(["old"]);
      } else {
        setTimeout(populate, 350);
      }
    };
  } else if (dy || ks) input.oninput = populate;
  else input.parentElement.querySelector("button").onclick = populate;
}

async function main() {
  const executablePath = [
    process.env.MATRIXMEDIA_TEST_BROWSER_EXECUTABLE,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome", "/usr/bin/chromium",
  ].find((file) => file && fs.existsSync(file));
  assert.ok(executablePath, "请用 MATRIXMEDIA_TEST_BROWSER_EXECUTABLE 指定本机 Chromium 可执行文件");
  const selectLocationPoi = await loadSelector();
  const browser = await puppeteer.launch({
    executablePath, headless: "new", pipe: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    const name = "天河公园";
    for (const platform of ["抖音", "快手", "视频号"]) {
      const location = platform === "快手" ? "广东省/广州市/天河区|" + name : name;
      for (const scenario of ["success", "ambiguous", "wrong"]) {
        const label = platform + "/" + scenario;
        await page.setContent('<meta charset="utf-8"><body></body>');
        await page.evaluate(installFixture, platform, scenario, name);
        const result = selectLocationPoi(page, platform, location);
        if (scenario === "success") {
          assert.deepEqual(await result, { selected: true, name }, label);
        } else {
          await assert.rejects(result, scenario === "ambiguous" ? /多个精确匹配|同名/ : /回读/, label);
        }
        const clicks = await page.evaluate(() => window.fixtureClicks);
        assert.deepEqual(clicks, scenario === "ambiguous" ? [] : [[name, "中山大道"]], label);
      }
    }
    console.log("test-video-location-dom: 9/9 passed (offline, " + await browser.version() + ")");
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

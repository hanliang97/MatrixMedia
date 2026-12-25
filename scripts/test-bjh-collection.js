"use strict";

// 独立 DOM 测试：可将 jsdom@24 安装到临时目录并通过 NODE_PATH 引入，
// 不需要平台账号，不上传素材，也不访问网络。
require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});
const assert = require("node:assert/strict");
let JSDOM;
const { parsePublishArgs, publishBodyToArgv } = require("../src/main/cli/parsePublishArgs");
const { selectBjhCollection } = require("../src/main/services/upLoad/bjhCollection");

function fixture(html) {
  const { window } = new JSDOM(
    '<nav><a href="?type=set">合集</a></nav><main class="pages-videoV2-index">' + html + "</main>",
    { runScripts: "outside-only" }
  );
  // jsdom 没有布局引擎，仅替换可见性判断。每次用独立浏览器上下文执行序列化函数。
  window.HTMLElement.prototype.getClientRects = function () {
    return this.closest("[hidden]") ? [] : [{}];
  };
  let navigated = false;
  window.document.querySelector("nav a").onclick = () => (navigated = true);
  return {
    doc: window.document,
    evaluate: async (fn, ...args) => window.eval("(" + fn.toString() + ")")(...args),
    waitForTimeout: async () => {},
    check() {
      assert.equal(navigated, false);
      window.close();
    },
  };
}

async function test() {
  const body = {
    platform: "bjh", phone: "1-百家号", file: "./demo.mp4", title: "测试标题",
    collectionName: "旅行", draft: true,
  };
  const parsed = parsePublishArgs(publishBodyToArgv(body));
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.value.collection, "旅行");
  const data = { data: parsed.value };
  await selectBjhCollection(null, { data: {} });

  // 基础用例无需额外依赖，覆盖入口参数、轮询、回读及提交前表单重置。
  const steps = [];
  let selected = "";
  const mockPage = {
    evaluate: async (_fn, action, name) => {
      assert.equal(name, "旅行");
      steps.push(action);
      if (action === "read") return { selected };
      if (action === "choose") {
        if (steps.length === 2) return { pending: true };
        selected = name;
      }
      return { ok: true };
    },
    waitForTimeout: async () => {},
  };
  const check = await selectBjhCollection(mockPage, data);
  assert.deepEqual(steps, ["open", "choose", "choose", "read"]);
  await check();
  selected = "";
  await assert.rejects(check, /提交前回读不一致/);
  await assert.rejects(selectBjhCollection(null, { collection: "请选择合集" }), /完整名称/);
  console.log("test-bjh-collection: HTTP, CLI and pre-submit checks passed");

  try {
    require.resolve("jsdom");
  } catch (err) {
    if (err.code !== "MODULE_NOT_FOUND") throw err;
    console.log("跳过可选 DOM 用例：请安装 jsdom@24 后重跑");
    return;
  }
  ({ JSDOM } = require("jsdom"));
  const native = html => '<select aria-label="合集"><option>请选择合集</option>' + html + "</select>";
  const page = fixture(native("<option>旅行记录</option><option>旅行</option>"));
  let changed = 0;
  const select = page.doc.querySelector("select");
  select.onchange = () => changed++;
  const verify = await selectBjhCollection(page, data);
  assert.equal(changed, 1);
  assert.equal(select.selectedIndex, 2);
  await verify();
  select.selectedIndex = 1;
  await assert.rejects(verify, /提交前回读不一致/);
  page.check();

  for (const [html, reason] of [
    ["<header><select aria-label='合集'></select></header>", /未提供/],
    [native("<option>旅行记录</option>"), /未找到/],
    [native("<option>旅行</option><option> 旅行 </option>"), /同名/],
    [native("<option disabled>旅行</option>"), /不可用/],
    [native("") + native(""), /多个/],
    [native(""), /未找到/],
  ]) {
    const p = fixture(html);
    await assert.rejects(selectBjhCollection(p, data), e => e.noRetry && reason.test(e.message));
    p.check();
  }

  // #84：一个选项的全文与另一个选项的首行相同，不能依赖回读排除误选。
  for (const names of [["春季\n2026", "春季 2026\n3个作品"], ["春季 2026\n3个作品", "春季\n2026"]]) {
    const p = fixture(native(names.map(name => "<option>" + name + "</option>").join("")));
    const field = p.doc.querySelector("select");
    let changes = 0;
    field.onchange = () => changes++;
    await assert.rejects(selectBjhCollection(p, { collection: "春季 2026" }),
      err => err.noRetry && /首行/.test(err.message));
    assert.equal(changes, 0);
    assert.equal(field.selectedIndex, 0);
    p.check();
  }
  const combo = '<input readonly role="combobox" placeholder="请选择合集" aria-controls="items">' +
    '<div role="listbox" id="wrong"><div role="option">旅行</div></div>' +
    '<div role="listbox" id="items" hidden><div role="option">旅行</div></div>';
  for (const accepted of [true, false]) {
    const p = fixture(combo);
    const input = p.doc.querySelector("input");
    input.onclick = () => { p.doc.getElementById("items").hidden = false; };
    p.doc.querySelector("#items div").onclick = () => { input.value = accepted ? "旅行" : "旅行记录"; };
    if (accepted) await (await selectBjhCollection(p, data))();
    else await assert.rejects(selectBjhCollection(p, data), /回读不一致/);
    p.check();
  }
  console.log("test-bjh-collection passed");
}

test().catch(err => { console.error(err); process.exitCode = 1; });

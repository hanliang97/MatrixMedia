import path from "path";
import { selectBjhCollection } from "./bjhCollection.js";
import {
  readPageUrl,
  replyPublishFailure,
  replyPublishOutcome,
} from "./publishOutcome.js";
import { resolveBjhCreativeStatementLabel } from "../../../shared/creativeStatement.js";
import {
  WAIT_SELECTOR_APPEAR_MS,
  WAIT_UPLOAD_PROCESSING_MS,
  pollPageUntil,
} from "./uploadTimeouts.js";

async function selectBjhCreativeStatement(page, data) {
  const value = data.data && data.data.creativeStatement;
  console.log("[bjh] creativeStatement 值 =", value);
  // 注意：「无标注」对应百家号「无需声明」，也必须主动点选，不能跳过
  const label = resolveBjhCreativeStatementLabel(value);
  console.log("[bjh] 准备选择创作声明:", label);

  // 1. 触发创作声明 modal：input 通常是只读的，单点 input 不一定能打开，
  //    所以依次尝试在 DOM 层面派发 click 到 input / 其外层 .form-inner-wrap，并 focus 一下。
  try {
    await page.waitForSelector('input[placeholder="请选择创作声明"]', {
      visible: true,
      timeout: 15000,
    });
  } catch (_) {
    console.warn("未找到百家号创作声明输入框，跳过");
    return;
  }
  const triggerInfo = await page.evaluate(() => {
    const input = document.querySelector('input[placeholder="请选择创作声明"]');
    if (!input) return { ok: false, reason: "no-input" };
    const wrap = input.closest(".form-inner-wrap") || input.parentElement;
    // 先 focus，再分别点 input 和外层包裹（点哪个生效取决于站点的事件绑定位置）
    try {
      input.focus();
    } catch (_) {}
    try {
      input.click();
    } catch (_) {}
    if (wrap && wrap !== input) {
      try {
        wrap.click();
      } catch (_) {}
    }
    return {
      ok: true,
      wrapTag: wrap ? wrap.tagName : null,
      wrapCls: wrap ? wrap.className : null,
    };
  });
  console.log("[bjh] 已触发声明 input:", triggerInfo);

  // 2. 等弹窗出现（最长等 15s，弹窗未出现也可能是已经出现过被关掉/被遮罩盖住）
  try {
    await page.waitForSelector(
      ".cheetah-modal-content .cheetah-radio-wrapper",
      {
        visible: true,
        timeout: 15000,
      }
    );
  } catch (e) {
    console.warn("百家号创作声明弹窗未出现:", e?.message || e);
    return;
  }

  // 3. 在「必选声明」区点选对应文案的 radio：
  //    新版弹窗可能只渲染 .cheetah-modal-body，扩大根容器查找范围；
  //    同时把所有 radio 行文本列出来便于排查未命中时的真实文案。
  const pickResult = await page.evaluate((text) => {
    const modal =
      document.querySelector(".cheetah-modal-content") ||
      document.querySelector(".cheetah-modal-body") ||
      document.querySelector(".cheetah-modal") ||
      document;
    const norm = (t) =>
      String(t || "")
        .replace(/\s+/g, "")
        .trim();
    const target = norm(text);

    var wrappers = modal.querySelectorAll(".cheetah-radio-wrapper");
    var rowTexts = [];
    var getRow = function (w) {
      return w.closest(".flex.items-center") || w.parentElement || w;
    };
    for (var i = 0; i < wrappers.length; i++) {
      rowTexts.push(norm(getRow(wrappers[i]).textContent || ""));
    }

    // 1) 精确等于
    for (var i1 = 0; i1 < wrappers.length; i1++) {
      var w1 = wrappers[i1];
      var row1 = getRow(w1);
      if (norm(row1.textContent) === target) {
        var inp1 = w1.querySelector("input.cheetah-radio-input");
        if (inp1)
          try {
            inp1.click();
          } catch (_) {}
        try {
          w1.click();
        } catch (_) {}
        return { ok: true, mode: "row-equal", rows: rowTexts };
      }
    }
    // 2) 行文本包含
    for (var i2 = 0; i2 < wrappers.length; i2++) {
      var w2 = wrappers[i2];
      var row2 = getRow(w2);
      if (norm(row2.textContent).indexOf(target) !== -1) {
        var inp2 = w2.querySelector("input.cheetah-radio-input");
        if (inp2)
          try {
            inp2.click();
          } catch (_) {}
        try {
          w2.click();
        } catch (_) {}
        return { ok: true, mode: "row-includes", rows: rowTexts };
      }
    }
    // 3) span 文本反查
    var spans = modal.querySelectorAll("span");
    for (var i3 = 0; i3 < spans.length; i3++) {
      var sp = spans[i3];
      if (norm(sp.textContent) !== target) continue;
      var row3 = sp.parentElement;
      for (var k = 0; row3 && k < 6; k++) {
        var ri = row3.querySelector("input.cheetah-radio-input");
        var rl = row3.querySelector(".cheetah-radio-wrapper");
        if (ri || rl) {
          if (ri)
            try {
              ri.click();
            } catch (_) {}
          if (rl)
            try {
              rl.click();
            } catch (_) {}
          return { ok: true, mode: "span-walkup", rows: rowTexts };
        }
        row3 = row3.parentElement;
      }
    }
    return { ok: false, rows: rowTexts };
  }, label);

  console.log(
    `[bjh] radio 命中模式=${
      pickResult && pickResult.mode ? pickResult.mode : "miss"
    }; 弹窗里 ${
      pickResult && pickResult.rows ? pickResult.rows.length : 0
    } 个 radio 行文本: ${JSON.stringify((pickResult && pickResult.rows) || [])}`
  );
  const picked = pickResult && pickResult.ok;

  if (!picked) {
    console.warn(`未找到百家号创作声明选项: ${label}`);
    return;
  }
  await page.waitForTimeout(300);

  // 4. 点击弹窗底部「确定」按钮
  try {
    const confirmed = await page.evaluate(() => {
      const modal = document.querySelector(".cheetah-modal-content");
      if (!modal) return false;
      // 优先在 .cheetah-modal-footer 范围内取 primary 按钮
      const footer = modal.querySelector(".cheetah-modal-footer");
      const scope = footer || modal;
      const btn = scope.querySelector("button.cheetah-btn-primary");
      if (btn) {
        btn.click();
        return true;
      }
      return false;
    });
    if (!confirmed) {
      console.warn("未找到百家号创作声明确认按钮 button.cheetah-btn-primary");
    } else {
      console.log("[bjh] 已点击声明确认按钮");
    }
    await page.waitForTimeout(400);
  } catch (e) {
    console.warn("点击百家号声明确认按钮失败:", e?.message || e);
  }
}

/** 百家号底部操作区根节点 */
const BJH_OPERATOR_ROOT = "#new-operator-content .op-list-right";

/** 等待发布/存草稿按钮变为可点击（disabled 解除） */
async function waitForBjhActionButtonReady(page, buttonText, totalMs = 120000) {
  const deadline = Date.now() + totalMs;
  while (Date.now() < deadline) {
    const ok = await page
      .evaluate((text) => {
        const norm = (t) =>
          String(t || "")
            .replace(/\s+/g, "")
            .trim();
        const isReady = (el) => {
          if (!el) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            !el.disabled &&
            el.getAttribute("aria-disabled") !== "true" &&
            el.getAttribute("disabled") === null
          );
        };
        const root =
          document.querySelector("#new-operator-content .op-list-right") ||
          document;
        if (text === "发布") {
          const byTestId = root.querySelector(
            'button[data-testid="publish-btn"]'
          );
          if (isReady(byTestId)) return true;
        }
        for (const btn of root.querySelectorAll("button")) {
          if (norm(btn.textContent) === text && isReady(btn)) return true;
        }
        return false;
      }, buttonText)
      .catch(() => false);
    if (ok) return;
    await page.waitForTimeout(2000);
  }
  const err = new Error(`等待百家号「${buttonText}」按钮可点击超时`);
  err.name = "TimeoutError";
  throw err;
}

/** 读取发布/存草稿按钮当前状态，便于 disabled 时给出明确失败原因 */
async function getBjhActionButtonState(page, buttonText) {
  return page.evaluate(
    (rootSel, text) => {
      const norm = (t) =>
        String(t || "")
          .replace(/\s+/g, "")
          .trim();
      const root = document.querySelector(rootSel) || document;
      let btn = null;
      if (text === "发布") {
        btn = root.querySelector('button[data-testid="publish-btn"]');
      }
      if (!btn) {
        for (const b of root.querySelectorAll("button")) {
          if (norm(b.textContent) === text) {
            btn = b;
            break;
          }
        }
      }
      if (!btn) return { found: false };
      const disabled =
        btn.disabled ||
        btn.hasAttribute("disabled") ||
        btn.getAttribute("aria-disabled") === "true";
      return {
        found: true,
        disabled,
        text: norm(btn.textContent),
        testId: btn.getAttribute("data-testid") || "",
        cls: btn.className || "",
      };
    },
    BJH_OPERATOR_ROOT,
    buttonText
  );
}

/** 仅当按钮可点击时才触发 click，避免 disabled 灰色按钮误点 */
async function clickBjhActionButton(page, buttonText) {
  return page.evaluate(
    (rootSel, text) => {
      const norm = (t) =>
        String(t || "")
          .replace(/\s+/g, "")
          .trim();
      const isReady = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          !el.disabled &&
          el.getAttribute("aria-disabled") !== "true" &&
          el.getAttribute("disabled") === null
        );
      };
      const root = document.querySelector(rootSel) || document;
      let btn = null;
      if (text === "发布") {
        btn = root.querySelector('button[data-testid="publish-btn"]');
      }
      if (!btn) {
        for (const b of root.querySelectorAll("button")) {
          if (norm(b.textContent) === text) {
            btn = b;
            break;
          }
        }
      }
      if (!btn && text === "发布") {
        btn = root.querySelector(
          "button.cheetah-btn-primary.cheetah-btn-solid"
        );
      }
      if (!btn) return { ok: false, reason: "not-found" };
      if (!isReady(btn)) {
        return {
          ok: false,
          reason: "disabled",
          text: norm(btn.textContent),
          testId: btn.getAttribute("data-testid") || "",
        };
      }
      btn.click();
      return { ok: true, text: norm(btn.textContent) };
    },
    BJH_OPERATOR_ROOT,
    buttonText
  );
}

export default async function (page, data, window, event) {
  const isDraftMode =
    data.publishMode === "draft" || data.publishToDraft === true;
  // 使用try-catch包装所有可能出错的操作
  try {
    await page.waitForTimeout(2000);
    // 百家号新版页面把上传 input 挂到了 .pages-videoV2-index 下；
    // 兼容老版 .video-main-container：用 OR 选择器一起等。
    const UPLOAD_SELECTORS = [
      '.pages-videoV2-index input[type="file"]',
      '.video-main-container input[type="file"]',
    ];
    const combinedSelector = UPLOAD_SELECTORS.join(", ");
    await page.waitForSelector(combinedSelector, {
      timeout: WAIT_SELECTOR_APPEAR_MS,
    });
    const uploadInputs = await page.$$(combinedSelector);
    if (!uploadInputs.length) throw new Error("未找到百家号上传 input");
    const uploadFileHandle = uploadInputs[0];
    await uploadFileHandle.uploadFile(path.resolve(data.filePath));
    console.log(`[bjh] 已通过 ${combinedSelector} 上传文件`);
  } catch (err) {
    console.error("文件上传失败:", err);
    // 不抛出错误，继续执行后续步骤
  }

  try {
    console.log("[bjh] 等待发布表单就绪...");
    // 上传完成后页面会重渲染，先等"创作声明" input 出现，作为表单完整渲染的信号
    try {
      await page.waitForSelector('input[placeholder="请选择创作声明"]', {
        visible: true,
        timeout: 60 * 1000,
      });
      console.log("[bjh] 发布表单已就绪（声明 input 已出现）");
    } catch (_) {
      console.warn("[bjh] 等待声明 input 超时，按当前 DOM 继续尝试找标题");
    }
    // 再等一拍，避免 transition 过程中 DOM 还在变
    await page.waitForTimeout(800);

    // 打印页面上所有 input / textarea / contenteditable，定位标题输入框真实选择器
    const fieldDump = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll("input")].map((el) => ({
        tag: "input",
        id: el.id || "",
        placeholder: el.placeholder || "",
        type: el.type || "",
        maxlength: el.getAttribute("maxlength") || "",
        readonly: el.readOnly,
      }));
      const textareas = [...document.querySelectorAll("textarea")].map(
        (el) => ({
          tag: "textarea",
          id: el.id || "",
          placeholder: el.placeholder || "",
          maxlength: el.getAttribute("maxlength") || "",
          readonly: el.readOnly,
          class: el.className || "",
        })
      );
      const editables = [
        ...document.querySelectorAll('[contenteditable="true"]'),
      ].map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || "",
        class: el.className || "",
        placeholder:
          el.getAttribute("data-placeholder") ||
          el.getAttribute("placeholder") ||
          "",
        text: (el.textContent || "").slice(0, 30),
      }));
      return { inputs, textareas, editables };
    });
    console.log("[bjh] inputs:", JSON.stringify(fieldDump.inputs));
    console.log("[bjh] textareas:", JSON.stringify(fieldDump.textareas));
    console.log("[bjh] contenteditable:", JSON.stringify(fieldDump.editables));

    // 新版百家号标题是 contenteditable div（class 形如 FeEditorApp-xxx-contentEditable），
    // hash 中段每次构建可能变，用前缀+后缀模糊匹配。
    const TITLE_SELECTOR =
      'div[contenteditable="true"][class*="contentEditable"], div[contenteditable="true"][class*="FeEditorApp"]';
    await page.waitForSelector(TITLE_SELECTOR, { timeout: 20 * 1000 });
    const titleHandle = await page.$(TITLE_SELECTOR);
    if (!titleHandle) throw new Error("未找到标题 contenteditable");

    // 默认值是文件名前缀，需要先清空。
    // 注意：不要用 page.evaluate + selection API，打包压缩后局部变量会被改名
    // 导致 "ReferenceError: r is not defined"。这里全部走 puppeteer 原生 API。
    const expectedTitle = String(data.data.title || data.data.bt1 || "").trim();
    const readTitle = () =>
      titleHandle.evaluate(function (el) {
        return String(el.textContent || "").replace(/\s+/g, " ").trim();
      });
    // 清空手法经真实页面 15 轮实测确定（每轮先写脏文本统一起点，各手法 3 次）：
    //   focus + Cmd/Ctrl+A + Backspace        3/3 通过  ← 采用
    //   focus + Cmd/Ctrl+A 后直接 type（选区替换） 3/3 通过
    //   三击 + Cmd+A + Backspace              0/3       ← 三击会扰动选区，让全选删不掉
    //   selectAllChildren + execCommand("delete") 0/3   ← 只动 DOM，框架立刻恢复
    //   textContent = ""                      0/3       ← 同上
    // 结论：必须走真实键盘事件，且**绝对不能先三击**。
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    const clearTitle = async () => {
      await titleHandle.focus();
      await page.keyboard.down(modKey);
      await page.keyboard.press("KeyA");
      await page.keyboard.up(modKey);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(200);
    };
    // 清空 → 输入 → 回读，最多 2 轮。
    // 关键约束：**回读不为空就立刻中止，绝不带着残留往下 type**。
    // 清空一旦失效还继续输入，标题会按轮数叠加成 N 份（实测出现过期望 10 字、回读 30 字），
    // 回读校验越严格叠加得越厉害。带着错误标题发布比报错中止更糟。
    let lastRead = "";
    let titleOk = false;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await clearTitle();
      const remain = await readTitle();
      if (remain) {
        throw new Error(
          `百家号标题清空失败（第 ${attempt} 次）：仍残留「${remain.slice(0, 40)}」，已中止以免标题叠加`
        );
      }
      if (expectedTitle) {
        await titleHandle.focus();
        await page.keyboard.type(expectedTitle, { delay: 50 });
      }
      await page.waitForTimeout(300);
      lastRead = await readTitle();
      if (lastRead === expectedTitle) {
        titleOk = true;
        break;
      }
      console.warn(
        `[bjh] 标题回读不符（第 ${attempt} 次）：期望「${expectedTitle.slice(0, 30)}」，实际「${lastRead.slice(0, 40)}」`
      );
    }
    if (!titleOk) {
      throw new Error(
        `百家号标题未能正确写入：期望「${expectedTitle.slice(0, 40)}」，实际「${lastRead.slice(0, 40)}」，已中止发布以免带错标题`
      );
    }
    console.log("[bjh] 标题已输入并回读校验通过");
  } catch (err) {
    console.error("[bjh] 标题处理失败:", err?.message || err);
    // 标题错了不能继续发布（原来只打日志就往下走，会把文件名当标题发出去）。
    // 直接走失败回执而不是往上抛：外层没有兜底 catch，抛出去会变成「无回执」，
    // 记录会永远停在「发布中」，作者也拿不到明确原因。
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: `百家号标题写入失败，已中止发布：${err?.message || err}`,
      closeWindow: false,
    });
    return;
  }

  // 标题/地址填完后立即选择创作声明（必须声明）
  try {
    console.log("选择创作声明");
    await selectBjhCreativeStatement(page, data);
  } catch (e) {
    console.warn("百家号创作声明选择未完成:", e?.message || e);
  }

  // 点击提交按钮
  try {
    // 等待 .upload-step-progress  .progress-container.uploading 消失
    // 用 pollPageUntil 替代 waitForSelector，避免 puppeteer 默认 protocolTimeout
    // (约 180s) 在弱网/大文件下把 CDP Runtime.callFunctionOn 提前砍掉。
    await pollPageUntil(
      page,
      () =>
        !document.querySelector(
          ".upload-step-progress .progress-container.uploading"
        ),
      WAIT_UPLOAD_PROCESSING_MS,
      2000,
      "等待百家号视频上传完成超时"
    );
    await page.waitForTimeout(1000);

    const verifyCollection = await selectBjhCollection(page, data);
    const actionText = isDraftMode ? "存草稿" : "发布";

    // 草稿 / 发布 二选一点击，不能两个都点（先点存草稿会改变页面状态，发布按钮就摸不到了）
    try {
      await waitForBjhActionButtonReady(page, actionText);
    } catch (waitErr) {
      const btnState = await getBjhActionButtonState(page, actionText);
      console.log(`[bjh] ${actionText}按钮状态:`, JSON.stringify(btnState));
      if (btnState.found && btnState.disabled) {
        throw new Error(
          `${actionText}按钮不可用（视频质量不足或未满足发布条件），请在本页查看原因`
        );
      }
      throw waitErr;
    }

    // 基于操作区容器左上角的固定偏移量点击：
    //   存草稿：left 600px, top 30px
    //   发布：  left 700px, top 30px
    const opRoot = await page.$(".op-list.op-list-wrap-videoV2");
    const box = opRoot ? await opRoot.boundingBox() : null;
    if (!box)
      throw new Error(
        "未找到百家号操作区容器或无 boundingBox (.op-list .op-list-wrap-videoV2)"
      );
    console.log(
      "[bjh] 操作区 box=",
      JSON.stringify({ x: box.x, y: box.y, w: box.width, h: box.height })
    );

    const cx = box.x + (isDraftMode ? 500 : 700);
    const cy = box.y + 30;

    // 点击前先等 #cover-tabs-container 下的 .cheetah-progress-inner 消失，
    // 有则表示视频仍在上传中，等待最长 5 分钟。
    console.log(
      "[bjh] 检查视频是否仍在上传（#cover-tabs-container .cheetah-progress-inner）..."
    );
    await pollPageUntil(
      page,
      "(function(){" +
        "var container = document.querySelector('#cover-tabs-container');" +
        "if (!container) return true;" +
        "return !container.querySelector('.cheetah-progress-inner');" +
        "})()",
      5 * 60 * 1000,
      2000,
      "等待百家号视频上传进度条消失超时"
    ).catch((e) =>
      console.warn("[bjh] 进度条等待超时，强行继续:", e?.message || e)
    );
    console.log("[bjh] 视频上传进度条已消失，准备点击");

    // 点击后解析 .cheetah-message.cheetah-message-top 的图标类型：
    //   aria-label="info-circle"  → 成功提示，直接结束
    //   aria-label="close-circle" → 失败提示，重试
    //   10s 内不出现任何提示      → 也视为成功
    let clickSuccess = false;
    const urlBefore = readPageUrl(page);
    for (let attempt = 1; attempt <= 10; attempt++) {
      if (verifyCollection) {
        // 合集选择可能导致表单重排。回读后按操作名称点击，避免旧坐标误触发布。
        await verifyCollection();
        const action = await clickBjhActionButton(page, actionText);
        if (!action.ok) throw new Error("百家号操作按钮不可用：" + actionText);
      } else {
        await page.mouse.click(cx, cy, { delay: 80 });
      }
      console.log(`[bjh] 第 ${attempt} 次点击「${actionText}」`);

      // 等最多 10s，监听消息框出现
      const appeared = await page
        .waitForSelector(".cheetah-message.cheetah-message-top", {
          visible: true,
          timeout: 10000,
        })
        .then(() => true)
        .catch(() => false);

      if (!appeared) {
        console.log(`[bjh] 10s 内未出现任何提示，点击成功`);
        clickSuccess = true;
        break;
      }

      // 出现提示后，读取图标 aria-label 判断成功/失败
      const msgType = await page.evaluate(function () {
        var el = document.querySelector(".cheetah-message.cheetah-message-top");
        if (!el) return "unknown";
        var icon = el.querySelector('span[role="img"]');
        return icon ? icon.getAttribute("aria-label") || "unknown" : "unknown";
      });
      console.log(`[bjh] 消息提示图标类型: ${msgType}`);

      if (msgType === "info-circle") {
        console.log(`[bjh] 出现 info-circle 成功提示，点击成功`);
        clickSuccess = true;
        break;
      }

      // close-circle 或其他 → 失败，等提示消失后重试
      console.warn(`[bjh] 出现 ${msgType} 失败提示，第 ${attempt} 次重试...`);
      await page
        .waitForSelector(".cheetah-message.cheetah-message-top", {
          hidden: true,
          timeout: 5000,
        })
        .catch(() => {});
      await page.waitForTimeout(500);
    }

    if (!clickSuccess) {
      throw new Error(`百家号「${actionText}」多次点击后仍出现失败提示，放弃`);
    }

    console.log(
      isDraftMode ? "✅ 百家号视频已保存草稿" : "✅ 百家号视频上传成功"
    );
    await replyPublishOutcome({
      page,
      data,
      window,
      event,
      urlBefore,
      isDraftMode,
      successMessage: isDraftMode ? "保存草稿成功" : "上传成功",
    });
  } catch (err) {
    const failMessage = err?.message || "上传失败";
    await replyPublishFailure({
      page,
      data,
      window,
      event,
      message: failMessage,
      closeWindow: false,
    });
    console.error("点击提交按钮失败:", err);
  }
}

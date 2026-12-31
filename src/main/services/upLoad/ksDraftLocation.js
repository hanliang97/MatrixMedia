import ptConfig from "../../config/ptConfig.js";
import { normalizeForCompare } from "./textReadback.js";

// 快手点击「取消」时重新读取视频草稿，随后编辑器会把位置重置。
// 仅观察这次页面自身的草稿保存与回读，不补发请求或修改平台数据。
function id(value) {
  if (typeof value !== "string" && !Number.isSafeInteger(value)) return "";
  return /^[1-9]\d*$/.test(String(value)) ? String(value) : "";
}

function snapshotKind(response) {
  const url = new URL(response.url());
  if (url.origin !== "https://cp.kuaishou.com" || !response.ok()) return "";
  const match = /^\/rest\/cp\/works\/v[23]\/video\/pc\/(publishInfo\/snapshot\/save|snapshot\/info)$/.exec(url.pathname);
  return match ? (match[1] === "snapshot/info" ? "load" : "save") : "";
}

function savedFields(request) {
  const body = (request.postData() || "").trim();
  return body.startsWith("{") ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body));
}

function waitFor(promise, timeoutMs) {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
const uncertain = evidence => ({ outcome: "unverified", evidence });

// 必须在选址前开始监听，以免漏掉页面防抖后的自动保存。
// 保存和回读分阶段接收：不采信点「取消」前读到的旧草稿。
export function watchKsDraftLocation(page, caption, { timeoutMs = 6000, settleMs = 6000 } = {}) {
  const expected = normalizeForCompare(caption);
  // 快手的 contenteditable 会把换行后的每行存成一个 div，保留正文及话题逐字比对。
  const [first, ...lines] = String(caption || "").split(/\r?\n/);
  const formatted = normalizeForCompare(first + lines.map(line => "<div>" + line + "</div>").join(""));
  let saved;
  let receive;
  let pending;
  function listen(kind) {
    pending = new Promise(resolve => { receive = { kind, resolve }; });
  }

  async function onResponse(response) {
    const current = receive;
    try {
      if (!current || snapshotKind(response) !== current.kind) return;
      const body = await response.json();
      if (body?.result !== 1) return;
      const saving = current.kind === "save";
      const data = saving ? savedFields(response.request()) : body.data;
      const file = id(data?.fileId);
      const poi = id(data?.poiId);
      const text = normalizeForCompare(data?.caption);
      if (!file || !expected || (text !== expected && text !== formatted)) return;
      if (saving && !poi) return;
      current.resolve({ file, poi, receivedAt: Date.now() });
    } catch (_) {
      // 页面切换时响应可能已失效；缺少证据时只报待核对，不记录报文。
    }
  }

  listen("save");
  page.on("response", onResponse);
  return {
    async beforeLeave() {
      saved = await waitFor(pending, timeoutMs);
      // 自动保存返回成功后立刻离开，快手仍可能用不带位置的旧快照覆盖本稿。
      // 给平台留出写入时间；若封面或挂车操作已耗时足够，则不额外等待。
      if (saved) {
        const remaining = saved.receivedAt + settleMs - Date.now();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      }
      listen("load");
    },
    async verify() {
      if (!saved) return uncertain("未确认快手已保存本次视频的位置");
      let draft = await waitFor(pending, timeoutMs);
      if (!draft || (draft.file === saved.file && !draft.poi)) {
        // 取消时的快照可能还没有地点。只重开一次投稿页，不点会清空位置的「继续编辑」。
        await new Promise(resolve => setTimeout(resolve, settleMs));
        listen("load");
        try {
          await page.goto(ptConfig.快手.upload, { waitUntil: "domcontentloaded", timeout: timeoutMs });
          draft = await waitFor(pending, timeoutMs);
        } catch (_) {
          return uncertain("重新打开快手投稿页核对位置失败");
        }
      }
      if (!draft || draft.file !== saved.file) return uncertain("未回读到本次快手视频草稿");
      if (draft.poi !== saved.poi) return uncertain("快手草稿位置为空或与保存时不一致");
      return { outcome: "verified", evidence: "快手草稿的视频、文案和地点编号与保存时一致" };
    },
    dispose() {
      page.off("response", onResponse);
      receive?.resolve(null);
      receive = null;
    },
  };
}

import { ipcRenderer } from "electron";
import { accountDisplayLabel, accountLoginFlagNameOf, buildAccountPartitionOf } from "../../shared/accountIdentity.js";
import { currentLoginCheck, loginCheckKey } from "../../shared/loginCheck.js";
import { clearAccountLoginFlag, setAccountLoginFlag } from "./accountLoginFlag";

const watchers = new Map();
const requests = new Map();
const revisions = new Map();
const refreshQueue = new Set();

function identity(account) {
  const { pt, phone, useRealBrowser } = account;
  return { pt, phone, useRealBrowser: Boolean(useRealBrowser), partition: buildAccountPartitionOf(account, pt) };
}

export function accountCheckKey(account) {
  return loginCheckKey(identity(account));
}

function normalize(record) {
  if (["checking", "error", "expired"].includes(record?.status)) return record;
  return currentLoginCheck(record);
}

function update(key, record) {
  revisions.set(key, (revisions.get(key) || 0) + 1);
  watchers.get(key)?.forEach(refresh => refresh(normalize(record)));
}

ipcRenderer.on("account:login-changed", (_event, key, record) => update(key, record));

async function readChecks(keys) {
  const before = keys.map(key => revisions.get(key));
  let rows;
  try {
    rows = await ipcRenderer.invoke("account:login-checks", keys);
  } catch (_) {
    rows = null;
  }
  const records = new Map();
  keys.forEach((key, i) => {
    if (before[i] !== revisions.get(key)) {
      records.set(key, { status: "checking" });
      return;
    }
    const record = requests.has(key) ? { status: "checking" } : normalize(rows ? rows[key] : { status: "error" });
    records.set(key, record);
    watchers.get(key)?.forEach(refresh => refresh(record));
  });
  return records;
}

// 同一轮渲染只读一次本地记录。唤醒、切回应用和提交时重新核对绝对截止时间。
function refreshSoon(key) {
  if (!refreshQueue.size) Promise.resolve().then(() => {
    const keys = [...refreshQueue];
    refreshQueue.clear();
    return readChecks(keys);
  });
  refreshQueue.add(key);
}

window.addEventListener("focus", () => watchers.forEach((_, key) => refreshSoon(key)));

export function watchLoginCheck(key, onChange) {
  let timer;
  const refresh = record => {
    clearTimeout(timer);
    onChange(record);
    if (record?.expiresAt && record.status !== "expired") {
      timer = setTimeout(() => refreshSoon(key), Math.max(0, record.expiresAt - Date.now()));
    }
  };
  if (!watchers.has(key)) watchers.set(key, new Set());
  watchers.get(key).add(refresh);
  refreshSoon(key);
  return () => {
    clearTimeout(timer);
    const group = watchers.get(key);
    group.delete(refresh);
    if (!group.size) watchers.delete(key);
  };
}

export function verifyAccountLogin(account) {
  const args = identity(account);
  const key = loginCheckKey(args);
  if (requests.has(key)) return requests.get(key);
  update(key, { status: "checking" });
  const request = (async () => {
    let record;
    try {
      record = normalize(await ipcRenderer.invoke("account:verify-login", args));
    } catch (_) { /* IPC 中断时允许手动重试 */ }
    record = record || { status: "error" };
    update(key, record);
    if (key === args.partition) {
      const name = accountLoginFlagNameOf(account, args.pt);
      try {
        if (record.status === "valid") setAccountLoginFlag(name, record.expiresAt);
        if (record.status === "invalid") {
          clearAccountLoginFlag(name);
          document.cookie = name + "=; Max-Age=0; path=/";
        }
      } catch (_) { /* 辅助标记不可写不影响主进程验证记录 */ }
    }
    return record.status;
  })().finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

async function pendingAccounts(accounts) {
  const unique = new Map(accounts.map(item => [accountCheckKey(item), item]));
  const records = await readChecks([...unique.keys()]);
  return [...unique].map(([key, account]) => ({
    account, status: requests.has(key) ? "checking" : records.get(key)?.status,
  })).filter(item => item.status !== "valid");
}

async function verifyMissing(rows) {
  const queue = rows.filter(row => row.status !== "checking");
  const worker = async () => {
    while (queue.length) {
      const { account } = queue.shift();
      // 前面的账号验证期间，其他分组或单账号按钮可能已经完成了这个账号的验证。
      const [latest] = await pendingAccounts([account]);
      if (latest && latest.status !== "checking") await verifyAccountLogin(account);
    }
  };
  await Promise.all([worker(), worker()]);
}

export async function verifyGroupLogin(parent) {
  const group = this.treeData.find(item => item.id === parent.id);
  if (!group || group.checking) return;
  this.$set(group, "checking", true);
  try {
    const rows = await pendingAccounts(group.children);
    if (!rows.length) this.$message.success("该分组所有账号均已通过验证");
    else await verifyMissing(rows);
  } finally {
    group.checking = false;
  }
}

// 先检查全部目标，再允许写入第一条任务。补验后保留表单，由用户确认是否继续发布。
export async function confirmPublishLogin(vm, accounts) {
  const rows = await pendingAccounts(accounts);
  if (!rows.length) return true;
  const labels = { invalid: "登录已失效", error: "请重新验证", checking: "验证中" };
  const h = vm.$createElement;
  const content = h("div", [
    h("p", "以下账号尚未通过登录验证，本批次未提交。"),
    h("ul", { style: { maxHeight: "240px", overflow: "auto", paddingLeft: "20px" } },
      rows.map(({ account, status }) => h("li", accountDisplayLabel(account) + "　" + (labels[status] || "待验证")))),
    h("p", "验证通过后请再次点击发布。"),
  ]);
  try {
    await vm.$confirm(content, "请先验证登录", {
      type: "warning", confirmButtonText: "一键验证未通过账号", cancelButtonText: "返回修改",
      showConfirmButton: rows.some(item => item.status !== "checking"),
    });
  } catch (_) {
    if (vm.attrsVisible) vm.goBackToPlatform();
    return false;
  }
  await verifyMissing(await pendingAccounts(rows.map(item => item.account)));
  const remaining = await pendingAccounts(accounts);
  if (!remaining.length) vm.$message.success("验证通过，请再次点击发布");
  else {
    if (vm.attrsVisible) vm.goBackToPlatform();
    vm.$message.warning("仍有账号未通过验证，请查看账号旁的提示");
  }
  return false;
}

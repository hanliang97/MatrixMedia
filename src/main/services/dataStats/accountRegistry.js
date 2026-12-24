"use strict";

/**
 * MatrixMedia 统计账号身份注册表。
 * accountKey 由调用方通过 shared/accountIdentity.js 规范化后传入。
 */

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const {
  normalizePlatform,
  sanitizeAccountKey,
} = require("../../../shared/accountIdentityCore.cjs");

const REGISTRY_FILE = "account-registry.json";

function identityKey(platform, accountKey) {
  const pt = normalizePlatform(platform);
  const key = sanitizeAccountKey(accountKey);
  if (!pt || !key) return "";
  return JSON.stringify([pt, key]);
}

function readRegistry(baseDir) {
  const file = path.join(baseDir, REGISTRY_FILE);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    // 权限或占用错误不能当作空注册表，否则下一次写入会替换已有账号 ID。
    if (error.code === "ENOENT") return { version: 1, accounts: {} };
    throw error;
  }
  if (!parsed || parsed.version !== 1 || !parsed.accounts ||
      typeof parsed.accounts !== "object" || Array.isArray(parsed.accounts)) {
    throw new Error("账号身份注册表格式无效，已停止写入以保护现有身份映射");
  }
  return parsed;
}

function writeRegistry(baseDir, registry) {
  fs.mkdirSync(baseDir, { recursive: true });
  const file = path.join(baseDir, REGISTRY_FILE);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(registry, null, 2), { flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch (_) {
      /* 清理临时文件失败不影响原注册表 */
    }
  }
}

function sleepSync(ms) {
  try {
    const buf = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(buf), 0, 0, ms);
  } catch (_) {
    const until = Date.now() + ms;
    while (Date.now() < until) {}
  }
}

function withRegistryLock(baseDir, fn) {
  fs.mkdirSync(baseDir, { recursive: true });
  const lock = path.join(baseDir, "account-registry.lock");
  let fd;
  let denied = 0;
  for (let attempt = 0; attempt < 300; attempt++) {
    try {
      fd = fs.openSync(lock, "wx");
      break;
    } catch (error) {
      // Windows 删除文件后可能短暂拒绝同名独占创建。仅重试打开操作，不能误删别人的锁。
      if (error.code === "EEXIST") {
        try {
          if (Date.now() - fs.statSync(lock).mtimeMs > 30_000) fs.unlinkSync(lock);
        } catch (_) {}
      } else if (process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error.code) && denied < 10) {
        denied += 1;
      } else {
        throw error;
      }
      sleepSync(10);
    }
  }
  if (fd === undefined) throw new Error("账号身份注册表正在被其他进程更新，请稍后重试");
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
    } finally {
      fs.closeSync(fd);
    }
    return fn();
  } finally {
    try { fs.unlinkSync(lock); } catch (_) {}
  }
}

function findIdentityMatches(registry, platform, accountKey) {
  const pt = normalizePlatform(platform);
  const key = sanitizeAccountKey(accountKey);
  return Object.entries(registry.accounts)
    .filter(([, account]) =>
      normalizePlatform(account.platform) === pt &&
      sanitizeAccountKey(account.accountKey) === key
    )
    .map(([keyName, account]) => ({ keyName, account }));
}

function upsertAccount(baseDir, input) {
  return withRegistryLock(baseDir, () => {
    const platform = normalizePlatform(input && input.platform);
    const accountKey = sanitizeAccountKey(input && input.accountKey);
    const key = identityKey(platform, accountKey);
    if (!key) throw new Error("注册统计账号需要 platform 和 accountKey");
    const registry = readRegistry(baseDir);
    const matches = findIdentityMatches(registry, platform, accountKey);
    if (matches.length > 1) {
      throw new Error(`检测到重复账号身份映射：${platform}/${accountKey}，已停止自动合并`);
    }
    const existing = matches[0] ? matches[0].account : registry.accounts[key];
    const existingKey = matches[0] ? matches[0].keyName : key;
    const now = Date.now();
    const previousGroups = new Set(existing && Array.isArray(existing.groupNames) ? existing.groupNames : []);
    const previousLegacyGroups = new Set(existing && Array.isArray(existing.legacyGroupNames) ? existing.legacyGroupNames : []);
    const groups = Array.isArray(input && input.currentGroups)
      ? new Set(input.currentGroups.map((value) => String(value || "").trim()).filter(Boolean))
      : new Set(previousGroups);
    const legacyGroups = Array.isArray(input && input.currentLegacyGroups)
      ? new Set(input.currentLegacyGroups.map((value) => String(value || "").trim()).filter(Boolean))
      : new Set(previousLegacyGroups);
    const group = String((input && input.group) || "").trim();
    if (group && !Array.isArray(input && input.currentGroups)) groups.add(group);
    const legacyGroup = String((input && input.legacyGroup) || "").trim();
    if (legacyGroup && !Array.isArray(input && input.currentLegacyGroups)) legacyGroups.add(legacyGroup);
    const groupHistory = new Set(existing && Array.isArray(existing.groupHistory) ? existing.groupHistory : previousGroups);
    for (const value of groups) groupHistory.add(value);
    const account = {
      ...existing,
      accountId: existing ? existing.accountId : `ledger_${randomUUID()}`,
      platform,
      accountKey,
      accountName: String((input && input.accountName) || (existing && existing.accountName) || "").trim(),
      groupNames: [...groups],
      legacyGroupNames: [...legacyGroups],
      groupHistory: [...groupHistory],
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    // 台账每次打开都会核对清单，未变更的身份无需重写注册表。
    if (existing && existingKey === key &&
        JSON.stringify({ ...account, updatedAt: existing.updatedAt }) === JSON.stringify(existing)) {
      return existing;
    }
    if (existingKey !== key) delete registry.accounts[existingKey];
    registry.accounts[key] = account;
    writeRegistry(baseDir, registry);
    return account;
  });
}

function listAccounts(baseDir) {
  return Object.values(readRegistry(baseDir).accounts);
}

function accountById(baseDir, accountId) {
  return listAccounts(baseDir).find((account) => account.accountId === accountId) || null;
}

function accountsByIdentity(baseDir, platform, accountKey) {
  return findIdentityMatches(readRegistry(baseDir), platform, accountKey)
    .map(({ account }) => account);
}

module.exports = {
  REGISTRY_FILE,
  identityKey,
  normalizePlatform,
  sanitizeAccountKey,
  upsertAccount,
  listAccounts,
  accountById,
  accountsByIdentity,
};

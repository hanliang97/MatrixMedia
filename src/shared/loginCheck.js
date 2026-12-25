// 只以最近一次在线验证为准，查看、启动或发布任务都不能续期。
export const LOGIN_CHECK_TTL_MS = 72 * 60 * 60 * 1000;

export function loginCheckKey({ partition, pt, useRealBrowser }) {
  return pt === "小红书" && useRealBrowser ? "chrome:" + partition : partition;
}

export function loginCheckRecord(status, expireMs, now = Date.now()) {
  const expiresAt = status === "valid" && Number.isFinite(expireMs)
    ? Math.min(expireMs, now + LOGIN_CHECK_TTL_MS) : now + LOGIN_CHECK_TTL_MS;
  return { status, checkedAt: now, expiresAt };
}

export function currentLoginCheck(record, now = Date.now()) {
  if (!record || !["valid", "invalid", "error"].includes(record.status) ||
      !Number.isFinite(record.checkedAt) || record.checkedAt <= 0 || record.checkedAt > now ||
      !Number.isFinite(record.expiresAt)) return null;
  const expiresAt = Math.min(record.expiresAt, record.checkedAt + LOGIN_CHECK_TTL_MS);
  return { ...record, expiresAt, status: now >= expiresAt ? "expired" : record.status };
}

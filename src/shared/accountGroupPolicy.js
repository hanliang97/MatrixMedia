"use strict";

/**
 * 返回指定分组尚未添加的媒体平台。accountTree 为 permission store 生成的账号树。
 */
export function getAvailablePlatforms(platformOptions, accountTree, group) {
  const selectedGroup = String(group || "").trim();
  if (!selectedGroup) return platformOptions || [];
  const children =
    (accountTree && accountTree[selectedGroup] && accountTree[selectedGroup].children) ||
    [];
  const existing = new Set(
    children
      .map((child) => String((child && child.meta && child.meta.pt) || "").trim())
      .filter(Boolean)
  );
  return (platformOptions || []).filter((platform) => {
    const key = String((platform && platform.key) || "").trim();
    return key && !existing.has(key);
  });
}

/** 指定分组是否已经有该平台账号。 */
export function hasPlatformInGroup(accountTree, group, platform) {
  const selectedGroup = String(group || "").trim();
  const selectedPlatform = String(platform || "").trim();
  if (!selectedGroup || !selectedPlatform) return false;
  const children =
    (accountTree && accountTree[selectedGroup] && accountTree[selectedGroup].children) ||
    [];
  return children.some(
    (child) => String((child && child.meta && child.meta.pt) || "").trim() === selectedPlatform
  );
}

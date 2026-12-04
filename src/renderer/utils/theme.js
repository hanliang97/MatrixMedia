/**
 * 外观偏好与主题解析（纯函数，Electron/Vue 无关，便于 Node 单测）。
 *
 * localStorage 键 mm-appearance 存：
 *   { theme: "dark" | "light" | "system",
 *     density: "comfortable" | "compact",
 *     motion: "system" | "reduced" }
 *
 * 默认 theme = system（跟随操作系统），density = comfortable，motion = system。
 */

export const APPEARANCE_KEY = "mm-appearance";

export const THEME_VALUES = ["dark", "light", "system"];
export const DENSITY_VALUES = ["comfortable", "compact"];
export const MOTION_VALUES = ["system", "reduced"];

export const DEFAULT_APPEARANCE = {
  theme: "system",
  density: "comfortable",
  motion: "system",
};

/**
 * 把「偏好主题」解析为实际生效主题。
 * - dark / light：手动覆盖，直接生效；
 * - system：跟随系统（systemDark 为 matchMedia("(prefers-color-scheme: dark)") 的结果）；
 * - 其它非法值：回退 dark（暗色优先的工作台定位，且避免裸样式）。
 */
export function resolveTheme(preference, systemDark) {
  if (preference === "dark") return "dark";
  if (preference === "light") return "light";
  if (preference === "system") return systemDark ? "dark" : "light";
  return "dark";
}

/** 归一化外观偏好：非法/缺失字段回退默认值 */
export function normalizeAppearance(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    theme: THEME_VALUES.includes(src.theme) ? src.theme : DEFAULT_APPEARANCE.theme,
    density: DENSITY_VALUES.includes(src.density)
      ? src.density
      : DEFAULT_APPEARANCE.density,
    motion: MOTION_VALUES.includes(src.motion)
      ? src.motion
      : DEFAULT_APPEARANCE.motion,
  };
}

/**
 * 从存储读取外观偏好（storage 兼容 localStorage 的 getItem 接口）。
 * 存储损坏/缺失时返回默认值，绝不抛错。
 */
export function readAppearance(storage) {
  try {
    const text = storage && storage.getItem ? storage.getItem(APPEARANCE_KEY) : null;
    if (!text) return { ...DEFAULT_APPEARANCE };
    return normalizeAppearance(JSON.parse(text));
  } catch (e) {
    return { ...DEFAULT_APPEARANCE };
  }
}

/** 写入外观偏好（storage 兼容 localStorage 的 setItem 接口） */
export function writeAppearance(storage, appearance) {
  const normalized = normalizeAppearance(appearance);
  try {
    if (storage && storage.setItem) {
      storage.setItem(APPEARANCE_KEY, JSON.stringify(normalized));
    }
  } catch (e) {
    /* 隐私模式等写入失败时静默，主题仅在本次会话生效 */
  }
  return normalized;
}

/**
 * 把偏好写到 <html> 的 data-theme / data-density / data-motion。
 * doc 缺省时取全局 document（纯测试环境可传桩）。
 */
export function applyTheme(appearance, doc) {
  const d = doc || (typeof document !== "undefined" ? document : null);
  const normalized = normalizeAppearance(appearance);
  if (!d || !d.documentElement) return normalized;

  const systemDark = isSystemDark();
  d.documentElement.setAttribute(
    "data-theme",
    resolveTheme(normalized.theme, systemDark)
  );
  d.documentElement.setAttribute("data-density", normalized.density);
  d.documentElement.setAttribute("data-motion", normalized.motion);
  return normalized;
}

/** 系统是否处于暗色（无 matchMedia 的环境回退 true，暗色优先） */
export function isSystemDark() {
  try {
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
  } catch (e) {
    /* fallthrough */
  }
  return true;
}

/**
 * renderer 启动时调用：应用当前偏好，并在 theme=system 时监听系统主题切换。
 * 返回取消监听函数。
 */
export function initTheme() {
  const appearance = readAppearance(
    typeof localStorage !== "undefined" ? localStorage : null
  );
  applyTheme(appearance);

  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    const current = readAppearance(localStorage);
    // 仅 system 模式需要跟随系统实时切换
    if (current.theme === "system") applyTheme(current);
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }
  if (typeof mql.addListener === "function") {
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }
  return () => {};
}

/** 三态循环：light → dark → system → light */
export function nextTheme(current) {
  if (current === "light") return "dark";
  if (current === "dark") return "system";
  return "light";
}

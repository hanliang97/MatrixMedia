import { countArticleTitleLength, validateBjhTitle } from "./articleContent.js";

export const TT_STATEMENTS = [
  "取材网络", "引用站内", "个人观点，仅供参考", "引用AI",
  "虚构演绎，故事经历", "投资观点，仅供参考", "健康医疗分享，仅供参考",
];

export function wordTitle(path) {
  return String(path || "").split(/[\\/]/).pop().replace(/\.docx?$/i, "").trim();
}

export function newWordSettings() {
  return {
    covers: ["", "", ""], coverMode: "single",
    ttCovers: ["", "", ""], ttCoverMode: "auto",
    statements: [], first: false, syncMicro: false, podcast: true, bjhAi: false,
  };
}

// 历史记录和定时任务只存本平台用到的字段。封面按用户选择的顺序传递。
export function platformOptions(pt, settings) {
  const tt = pt === "头条";
  // 两个平台共用一次 Word 导入，但各自使用独立的封面设置。
  const mode = tt ? (settings.ttCoverMode || "auto") : settings.coverMode;
  const selectedCovers = tt ? settings.ttCovers : settings.covers;
  const covers = mode === "auto" ? [] : selectedCovers.slice(0, mode === "triple" ? 3 : 1);
  return {
    coverMode: mode, covers,
    ...(tt ? { statements: [...settings.statements], first: settings.first, syncMicro: settings.syncMicro }
      : { podcast: settings.podcast, bjhAi: settings.bjhAi }),
  };
}

export function validateWordTarget(pt, title, options) {
  if (pt === "百家号") validateBjhTitle(title);
  if (pt === "头条") {
    const length = countArticleTitleLength(title);
    if (length < 2 || length > 30) throw new Error("头条号标题须为 2～30 字，请修改发布页标题");
    const statements = options.statements ?? [];
    if (!Array.isArray(statements) || statements.length > 1) {
      throw new Error("头条作品声明最多选择一项，请重新选择或不声明");
    }
    if (statements.some(item => !TT_STATEMENTS.includes(item))) {
      throw new Error("不支持的头条作品声明");
    }
  }
  const count = { single: 1, triple: 3, none: 0, auto: 0 }[options.coverMode];
  if (pt === "百家号" && !count) throw new Error("百家号文章封面图片为必选");
  if (count === undefined || options.covers.length !== count || options.covers.some(p => !String(p || "").trim())) {
    throw new Error(`${pt}需要选择 ${count || 0} 张封面图片`);
  }
  if (pt === "头条" && options.covers.some(p => !/\.(png|jpe?g)$/i.test(p))) {
    throw new Error("头条号封面仅支持 JPG、JPEG、PNG");
  }
  if (new Set(options.covers).size !== count) throw new Error("三图封面请选择三张不同的图片");
}

export function validateWordBatch(platforms, title, settings) {
  const targets = new Set(platforms);
  if (targets.size > 1 && settings.first) {
    throw new Error("双平台同发与头条首发的 72 小时独家要求冲突，请返回取消首发或仅选择头条号");
  }
  for (const pt of targets) validateWordTarget(pt, title, platformOptions(pt, settings));
}

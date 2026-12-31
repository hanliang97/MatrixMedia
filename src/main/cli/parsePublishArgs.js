"use strict";

import {
  PLATFORM_ALIASES,
  VIDEO_PUBLISH_CANONICAL,
  resolvePublishPlatform,
  isVideoPublishPlatform,
} from "../../shared/publishPlatforms.js";
import {
  resolveCreativeStatementForPlatform,
  getCreativeStatementPlatformKey,
} from "../../shared/creativeStatement.js";
import {
  VIDEO_LINK_TYPES,
  buildVideoLinkOption,
} from "../../shared/videoLink.js";
import {
  countCodePoints,
  validatePlatformTitle,
} from "../../shared/videoMetadata.js";
import { resolveVideoSchedule } from "../../shared/videoSchedule.js";
import { validateVideoLocation } from "../../shared/videoLocation.js";

export { PLATFORM_ALIASES, VIDEO_PUBLISH_CANONICAL, resolvePublishPlatform };

/**
 * 解析 `cli publish` 后的 argv（不含子命令名 publish）
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
export function parsePublishArgs(subArgv) {
  const args = Array.isArray(subArgv) ? subArgv : [];
  if (args.includes("--help") || args.includes("-h")) {
    return { ok: true, value: { help: true } };
  }

  const out = {
    platform: null,
    file: null,
    phone: null,
    partition: null,
    title: null,
    description: "",
    shortTitle: "",
    address: "",
    bookName: null,
    bt2: null,
    bq: "",
    publishAt: null,
    preferNativeSchedule: false,
    show: false,
    closeWindowAfterPublish: true,
    dir: null,
    config: null,
    cover: null,
    horizontalCover: null,
    creativeStatement: null,
    draft: false,
    noDownload: false,
    collection: null,
    sphLinkType: null,
    sphLinkValue: null,
    dyLinkType: null,
    dyLinkValue: null,
    ksLinkType: null,
    ksLinkValue: null,
    publishOptions: {},
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--platform" || a === "-p") {
      out.platform = args[++i];
    } else if (a === "--file" || a === "-f") {
      out.file = args[++i];
    } else if (a === "--phone") {
      out.phone = args[++i];
    } else if (a === "--partition") {
      out.partition = args[++i];
    } else if (a === "--title" || a === "-t") {
      out.title = args[++i];
    } else if (a === "--description" || a === "--desc") {
      out.description = args[++i] || "";
    } else if (a === "--short-title") {
      out.shortTitle = args[++i] || "";
    } else if (a === "--address") {
      if (
        i + 1 >= args.length ||
        !String(args[i + 1] || "").trim() ||
        String(args[i + 1]).startsWith("-")
      ) {
        return { ok: false, error: "--address 必须提供非空地点关键词" };
      }
      out.address = String(args[++i]).trim();
    } else if (a.startsWith("--address=")) {
      const address = a.slice("--address=".length).trim();
      if (!address) {
        return { ok: false, error: "--address 必须提供非空地点关键词" };
      }
      out.address = address;
    } else if (a === "--name" || a === "--book-name") {
      out.bookName = args[++i];
    } else if (a === "--bt2") {
      out.bt2 = args[++i];
    } else if (a === "--tags" || a === "--bq") {
      out.bq = args[++i] || "";
    } else if (a === "--publish-at") {
      out.publishAt = args[++i];
    } else if (a === "--prefer-native-schedule") {
      out.preferNativeSchedule = true;
    } else if (a === "--show") {
      out.show = true;
    } else if (a === "--no-close-window") {
      out.closeWindowAfterPublish = false;
    } else if (a === "--dir") {
      out.dir = args[++i];
    } else if (a === "--config" || a === "--xlsx") {
      out.config = args[++i];
    } else if (a === "--cover") {
      out.cover = args[++i];
    } else if (a === "--horizontal-cover" || a === "--cover-horizontal") {
      out.horizontalCover = args[++i];
    } else if (a === "--creative-statement" || a === "--cs") {
      out.creativeStatement = args[++i];
    } else if (a === "--draft") {
      out.draft = true;
    } else if (a === "--no-download") {
      out.noDownload = true;
    } else if (a === "--collection") {
      if (i + 1 >= args.length || !String(args[i + 1] || "").trim()) {
        return { ok: false, error: "--collection 必须提供非空合集名称" };
      }
      out.collection = String(args[++i]).trim();
    } else if (a.startsWith("--collection=")) {
      const val = a.slice("--collection=".length).trim();
      if (!val) {
        return { ok: false, error: "--collection 必须提供非空合集名称" };
      }
      out.collection = val;
    } else if (a === "--sph-link-type") {
      out.sphLinkType = args[++i];
    } else if (a === "--sph-link-value") {
      out.sphLinkValue = args[++i];
    } else if (a === "--sph-product-id") {
      // 商品上架快捷参数：等价于 --sph-link-type product --sph-link-value <id>
      out.sphLinkType = VIDEO_LINK_TYPES.PRODUCT;
      out.sphLinkValue = args[++i];
    } else if (a === "--sph-drama-id") {
      // 小程序短剧快捷参数：等价于 --sph-link-type mini_drama --sph-link-value <短剧名称>
      out.sphLinkType = VIDEO_LINK_TYPES.MINI_DRAMA;
      out.sphLinkValue = args[++i];
    } else if (a === "--sph-series-id") {
      // 视频号剧集快捷参数：等价于 --sph-link-type sph_series --sph-link-value <剧集名称>
      out.sphLinkType = VIDEO_LINK_TYPES.SPH_SERIES;
      out.sphLinkValue = args[++i];
    } else if (a === "--dy-link-type") {
      out.dyLinkType = args[++i];
    } else if (a === "--dy-link-value") {
      out.dyLinkValue = args[++i];
    } else if (a === "--dy-product-url") {
      // 抖音商品挂车快捷参数：等价于 --dy-link-type product --dy-link-value <商品链接>
      out.dyLinkType = VIDEO_LINK_TYPES.PRODUCT;
      out.dyLinkValue = args[++i];
    } else if (a === "--ks-link-type") {
      out.ksLinkType = args[++i];
    } else if (a === "--ks-link-value") {
      out.ksLinkValue = args[++i];
    } else if (a === "--ks-product-name") {
      // 快手商品挂车快捷参数：等价于 --ks-link-type product --ks-link-value <货架商品完整名称>
      out.ksLinkType = VIDEO_LINK_TYPES.PRODUCT;
      out.ksLinkValue = args[++i];
    }
  }

  if (!out.platform) {
    return { ok: false, error: "缺少 --platform（或 -p），例如 dy / 抖音" };
  }
  const pt = resolvePublishPlatform(out.platform);
  if (!VIDEO_PUBLISH_CANONICAL.includes(pt)) {
    return { ok: false, error: `未知平台: ${out.platform}` };
  }
  out.platform = pt;
  if (out.bt2) {
    if (out.platform === "视频号" && !out.shortTitle) out.shortTitle = out.bt2;
    if (out.platform !== "视频号" && !out.description)
      out.description = out.bt2;
  }

  // 视频号链接是平台专属参数；误传给其他平台时直接忽略。
  if (out.platform === "视频号") {
    const hasType =
      out.sphLinkType != null && String(out.sphLinkType).trim() !== "";
    const hasValue =
      out.sphLinkValue != null && String(out.sphLinkValue).trim() !== "";
    // 只传商品编号时默认按商品上架处理。
    if (hasValue && !hasType) {
      out.sphLinkType = VIDEO_LINK_TYPES.PRODUCT;
    }
    const resolvedHasType =
      out.sphLinkType != null && String(out.sphLinkType).trim() !== "";
    if (resolvedHasType) {
      const typeAliases = {
        none: VIDEO_LINK_TYPES.NONE,
        无: VIDEO_LINK_TYPES.NONE,
        product: VIDEO_LINK_TYPES.PRODUCT,
        商品: VIDEO_LINK_TYPES.PRODUCT,
        mini_drama: VIDEO_LINK_TYPES.MINI_DRAMA,
        drama: VIDEO_LINK_TYPES.MINI_DRAMA,
        短剧: VIDEO_LINK_TYPES.MINI_DRAMA,
        小程序短剧: VIDEO_LINK_TYPES.MINI_DRAMA,
        微短剧: VIDEO_LINK_TYPES.MINI_DRAMA,
        sph_series: VIDEO_LINK_TYPES.SPH_SERIES,
        series: VIDEO_LINK_TYPES.SPH_SERIES,
        剧集: VIDEO_LINK_TYPES.SPH_SERIES,
        视频号剧集: VIDEO_LINK_TYPES.SPH_SERIES,
      };
      const linkType =
        typeAliases[String(out.sphLinkType).trim().toLowerCase()];
      if (!linkType) {
        return {
          ok: false,
          error:
            "--sph-link-type 当前仅支持 none、product、mini_drama 或 sph_series",
        };
      }
      if (linkType === VIDEO_LINK_TYPES.PRODUCT && !hasValue) {
        return {
          ok: false,
          error:
            "视频号商品上架必须提供 --sph-product-id 或 --sph-link-value <商品编号>",
        };
      }
      if (linkType === VIDEO_LINK_TYPES.MINI_DRAMA && !hasValue) {
        return {
          ok: false,
          error:
            "视频号短剧挂载必须提供 --sph-drama-id 或 --sph-link-value <短剧名称>",
        };
      }
      if (linkType === VIDEO_LINK_TYPES.SPH_SERIES && !hasValue) {
        return {
          ok: false,
          error:
            "视频号剧集挂载必须提供 --sph-series-id 或 --sph-link-value <剧集名称>",
        };
      }
      if (linkType === VIDEO_LINK_TYPES.NONE && hasValue) {
        return {
          ok: false,
          error: "--sph-link-type none 不应同时提供编号",
        };
      }
      const built = buildVideoLinkOption("视频号", linkType, out.sphLinkValue);
      if (!built.ok) return { ok: false, error: built.error };
      out.publishOptions = { link: built.value };
    }
  } else {
    out.sphLinkType = null;
    out.sphLinkValue = null;
  }

  // 抖音 / 快手商品挂车：与视频号同一套 publishOptions.link 契约，
  // 具体挂载实现见 upLoad/dy.js::attachDyProductLink 与 upLoad/ks.js::attachKsProductLink。
  // 参数误传给其他平台时直接忽略（与视频号一致）。
  const resolveProductLinkArgs = (platformName, ptKey, typeVal, valueVal, hint) => {
    const hasType = typeVal != null && String(typeVal).trim() !== "";
    const hasValue = valueVal != null && String(valueVal).trim() !== "";
    if (!hasType && !hasValue) return null;
    // 只传内容时默认按商品挂车
    const rawType = hasType ? typeVal : VIDEO_LINK_TYPES.PRODUCT;
    const typeAliases = {
      none: VIDEO_LINK_TYPES.NONE,
      无: VIDEO_LINK_TYPES.NONE,
      product: VIDEO_LINK_TYPES.PRODUCT,
      商品: VIDEO_LINK_TYPES.PRODUCT,
    };
    const linkType = typeAliases[String(rawType).trim().toLowerCase()];
    if (!linkType) {
      return { error: `--${ptKey}-link-type 当前仅支持 none 或 product` };
    }
    if (linkType === VIDEO_LINK_TYPES.PRODUCT && !hasValue) {
      return { error: `${platformName}商品挂车必须提供 ${hint}` };
    }
    if (linkType === VIDEO_LINK_TYPES.NONE && hasValue) {
      return { error: `--${ptKey}-link-type none 不应同时提供内容` };
    }
    // 抖音商品挂车要求商品短标题（平台硬性要求，≤10 字），由 --short-title 提供。
    const built = buildVideoLinkOption(platformName, linkType, valueVal, {
      shortTitle: out.shortTitle,
    });
    if (!built.ok) {
      // 抖音缺短标题时给出可操作的补参提示，而不是平台原文案
      if (
        platformName === "抖音" &&
        linkType === VIDEO_LINK_TYPES.PRODUCT &&
        /短标题/.test(String(built.error || ""))
      ) {
        return {
          error: `抖音商品挂车需要商品短标题（不超过 10 字），请同时提供 --short-title <短标题>`,
        };
      }
      return { error: built.error };
    }
    return { link: built.value };
  };

  if (out.platform === "抖音") {
    const r = resolveProductLinkArgs(
      "抖音", "dy", out.dyLinkType, out.dyLinkValue,
      "--dy-product-url 或 --dy-link-value <商品链接>"
    );
    if (r && r.error) return { ok: false, error: r.error };
    if (r && r.link) out.publishOptions = { ...out.publishOptions, link: r.link };
  } else {
    out.dyLinkType = null;
    out.dyLinkValue = null;
  }

  if (out.platform === "快手") {
    const r = resolveProductLinkArgs(
      "快手", "ks", out.ksLinkType, out.ksLinkValue,
      "--ks-product-name 或 --ks-link-value <货架商品完整名称>"
    );
    if (r && r.error) return { ok: false, error: r.error };
    if (r && r.link) out.publishOptions = { ...out.publishOptions, link: r.link };
  } else {
    out.ksLinkType = null;
    out.ksLinkValue = null;
  }

  const location = validateVideoLocation(
    out.platform,
    out.address,
    out.platform === "抖音" &&
      Boolean(
        out.publishOptions.link &&
          out.publishOptions.link.enabled &&
          out.publishOptions.link.type === VIDEO_LINK_TYPES.PRODUCT
      )
  );
  if (!location.ok) return location;
  out.address = location.value;

  if (!out.file && !out.dir) {
    return {
      ok: false,
      error:
        "缺少 --file（或 -f）视频文件路径，或 --dir + --config 批量目录模式",
    };
  }
  if (out.file && out.dir) {
    return { ok: false, error: "--file 和 --dir 不能同时使用" };
  }
  if (out.dir && !out.config) {
    return {
      ok: false,
      error: "--dir 批量模式必须同时提供 --config <xlsx路径>",
    };
  }

  if (!out.partition) {
    if (!out.phone) {
      return {
        ok: false,
        error:
          "缺少 --phone 或完整 --partition（与 GUI 一致，如 persist:13800138000抖音）",
      };
    }
    // 历史规则（phone "-" 前缀）先拼兜底 partition；发布执行层
    // （publishVideo）会按账号记录的 accountKey 重算标准 partition，
    // 传完整 --phone（如 "分组-账号名"）时也能命中新分组模型账号。
    const phoneSeg = String(out.phone).split("-")[0];
    out.partition = `persist:${phoneSeg}${out.platform}`;
  }

  if (!out.dir && (!out.title || !String(out.title).trim())) {
    return {
      ok: false,
      error:
        "缺少 --title（或 -t）视频标题（与 GUI「视频标题」一致，写入 data.bt1）",
    };
  }
  if (!out.dir) {
    const titleCheck = validatePlatformTitle(out.platform, out.title);
    if (!titleCheck.ok) {
      return { ok: false, error: titleCheck.error };
    }
  }
  // in dir mode title comes from xlsx per row, no global --title needed

  if (out.show) {
    console.warn(
      "MatrixMedia: CLI publish 不显示浏览器窗口，已忽略 --show（--no-close-window 仅在与 GUI 显示窗口时有关，CLI 下无效）。"
    );
    out.show = false;
  }

  if (out.platform === "视频号") {
    out.shortTitle = String(out.shortTitle || "").trim();
    if (out.shortTitle) {
      if (/[，。、\/,;:!?'"()\[\]{}<>]/.test(out.shortTitle)) {
        return {
          ok: false,
          error: "视频号短标题不能包含特殊标点符号",
        };
      }
      const length = Array.from(out.shortTitle).length;
      if (length < 6 || length > 16) {
        return {
          ok: false,
          error: "视频号短标题去除首尾空格后长度需为 6～16 字",
        };
      }
    }
  }

  // 逗号等分隔符不再只告警：直接统一转空格。
  // 日志里 21 次告警说明调用方一直在传逗号，而哔哩哔哩/小红书按空格切分，
  // 逗号会被当成标签内的字符，等于把标签写坏。
  if (out.bq && /[,，、;；|]/.test(out.bq)) {
    const before = String(out.bq);
    out.bq = before
      .replace(/[,，、;；|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    console.log(
      `MatrixMedia: --tags 中的 ,，、;；| 已统一转为空格（原值: ${before}）`
    );
  }

  if (out.bq) {
    const tags = String(out.bq).trim().split(/\s+/).filter(Boolean);
    if (tags.length > 4) {
      console.warn(
        `MatrixMedia: --tags 共 ${tags.length} 个，建议最多 4 个话题；多余标签会降低每个话题的权重，生成层请按相关性裁到 4 个以内。`
      );
    }
    const hashtagPlatforms = new Set(["视频号", "抖音", "快手"]);
    if (hashtagPlatforms.has(out.platform)) {
      out.bq = tags
        .map((t) =>
          String(t).startsWith("#") ? String(t) : `#${String(t).trim()}`
        )
        .join(" ");
    }
  }

  if (out.platform === "抖音") {
    const combinedDesc = [String(out.description || "").trim(), String(out.bq || "").trim()]
      .filter(Boolean)
      .join(" ");
    const descLen = countCodePoints(combinedDesc);
    if (descLen > 1000) {
      console.warn(
        `MatrixMedia: 抖音简介与话题合并后共 ${descLen} 字，超出 1000 字建议上限，可能触发页面截断或提交失败。`
      );
    }
  }

  const schedule = resolveVideoSchedule(out);
  if (!schedule.ok) return schedule;
  return { ok: true, value: out };
}

function pickBodyValue(body, keys) {
  for (const key of keys) {
    const val = body[key];
    if (val != null && String(val).trim() !== "") {
      return String(val);
    }
  }
  return null;
}

function normalizeBodyTags(value) {
  return String(value || "")
    .split(/[\s,，、;；|]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * 将 HTTP JSON 请求体转为 cli publish 等价 argv
 * @param {object} body
 * @returns {string[]}
 */
export function publishBodyToArgv(body) {
  if (!body || typeof body !== "object") return [];
  const argv = [];
  const pushPair = (keys, flag) => {
    const val = pickBodyValue(body, keys);
    if (val != null) {
      argv.push(flag, val);
    }
  };

  pushPair(["platform", "p"], "-p");
  pushPair(["file", "f"], "-f");
  pushPair(["phone"], "--phone");
  pushPair(["partition"], "--partition");
  pushPair(["title", "t"], "-t");
  pushPair(["description", "desc"], "--description");
  pushPair(["shortTitle", "short-title"], "--short-title");
  pushPair(["address"], "--address");
  pushPair(["bookName", "name", "book-name"], "--name");
  pushPair(["bt2"], "--bt2");
  const tags = pickBodyValue(body, ["tags", "bq"]);
  if (tags != null) argv.push("--tags", normalizeBodyTags(tags));
  pushPair(["publishAt", "publish-at"], "--publish-at");
  pushPair(
    ["creativeStatement", "creative-statement", "cs"],
    "--creative-statement"
  );
  pushPair(["cover", "coverPath", "cover-path"], "--cover");
  pushPair(
    [
      "horizontalCover",
      "horizontalCoverPath",
      "coverHorizontal",
      "horizontal-cover",
      "horizontal-cover-path",
      "cover-horizontal",
    ],
    "--horizontal-cover"
  );
  const sphLink =
    (body.sphLink && typeof body.sphLink === "object" && body.sphLink) ||
    (body.platformOptions &&
      body.platformOptions.sph &&
      body.platformOptions.sph.link);
  const sphProductId = pickBodyValue(body, [
    "sphProductId",
    "sph-product-id",
    "productId",
  ]);
  const sphDramaId = pickBodyValue(body, [
    "sphDramaId",
    "sph-drama-id",
    "dramaId",
  ]);
  const sphSeriesId = pickBodyValue(body, [
    "sphSeriesId",
    "sph-series-id",
    "seriesId",
  ]);
  if (sphProductId != null && String(sphProductId).trim() !== "") {
    argv.push("--sph-product-id", String(sphProductId).trim());
  } else if (sphDramaId != null && String(sphDramaId).trim() !== "") {
    argv.push("--sph-drama-id", String(sphDramaId).trim());
  } else if (sphSeriesId != null && String(sphSeriesId).trim() !== "") {
    argv.push("--sph-series-id", String(sphSeriesId).trim());
  } else if (sphLink && typeof sphLink === "object") {
    if (sphLink.type != null && String(sphLink.type).trim() !== "") {
      argv.push("--sph-link-type", String(sphLink.type));
    }
    if (sphLink.value != null && String(sphLink.value).trim() !== "") {
      argv.push("--sph-link-value", String(sphLink.value));
    }
  }

  if (body.show === true) argv.push("--show");
  if (body.closeWindowAfterPublish === false) argv.push("--no-close-window");
  if (body.draft === true) argv.push("--draft");
  if (body.preferNativeSchedule === true || body["prefer-native-schedule"] === true)
    argv.push("--prefer-native-schedule");
  if (body.noDownload === true || body["no-download"] === true)
    argv.push("--no-download");
  const collectionName = pickBodyValue(body, [
    "collection",
    "collectionName",
    "collection-name",
  ]);
  if (collectionName != null && String(collectionName).trim()) {
    argv.push("--collection", String(collectionName).trim());
  }

  // 抖音 / 快手商品挂车：与视频号同构，支持平台专属字段与 platformOptions.<pt>.link 两种写法。
  const pushProductLink = (ptKey, extraKeys, quickFlag) => {
    const link =
      (body[`${ptKey}Link`] && typeof body[`${ptKey}Link`] === "object"
        ? body[`${ptKey}Link`]
        : null) ||
      (body.platformOptions &&
        body.platformOptions[ptKey] &&
        body.platformOptions[ptKey].link);
    // 快捷字段（dyProductUrl / ksProductName）
    const quick = pickBodyValue(body, extraKeys);
    const quickStr = quick == null ? "" : String(quick).trim();
    if (quickStr) {
      argv.push(quickFlag, quickStr);
      return;
    }
    if (!link || typeof link !== "object") return;
    const type = link.type == null ? "" : String(link.type).trim();
    const value = link.value == null ? "" : String(link.value).trim();
    // 只给 value 时默认按商品挂车
    if (value) {
      argv.push(quickFlag, value);
    } else if (type) {
      argv.push(`--${ptKey}-link-type`, type);
    }
  };
  pushProductLink(
    "dy",
    ["dyProductUrl", "dy-product-url", "dyProductLinkUrl"],
    "--dy-product-url"
  );
  pushProductLink(
    "ks",
    ["ksProductName", "ks-product-name", "ksProductLinkName"],
    "--ks-product-name"
  );

  return argv;
}

/**
 * 解析 HTTP / CLI 共用的发布参数
 * @param {object} body
 */
export function parsePublishRequest(body) {
  return parsePublishArgs(publishBodyToArgv(body));
}

const SHARED_PUBLISH_BODY_KEYS = [
  "file",
  "f",
  "title",
  "t",
  "description",
  "desc",
  "shortTitle",
  "short-title",
  "address",
  "phone",
  "partition",
  "bookName",
  "name",
  "book-name",
  "bt2",
  "tags",
  "bq",
  "publishAt",
  "publish-at",
  "preferNativeSchedule",
  "prefer-native-schedule",
  "creativeStatement",
  "creative-statement",
  "cs",
  "cover",
  "coverPath",
  "cover-path",
  "horizontalCover",
  "horizontalCoverPath",
  "coverHorizontal",
  "horizontal-cover",
  "horizontal-cover-path",
  "cover-horizontal",
  "show",
  "closeWindowAfterPublish",
  "draft",
  "noDownload",
  "no-download",
  "collection",
  "collectionName",
  "collection-name",
  "platformOptions",
  "dyLink",
  "dyProductUrl",
  "dy-product-url",
  "dyProductLinkUrl",
  "sphLink",
  "sphProductId",
  "sph-product-id",
  "productId",
  "sphDramaId",
  "sph-drama-id",
  "dramaId",
  "sphSeriesId",
  "sph-series-id",
  "seriesId",
];

function extractSharedPublishBody(body) {
  const shared = {};
  for (const key of SHARED_PUBLISH_BODY_KEYS) {
    if (body[key] != null && body[key] !== "") {
      shared[key] = body[key];
    }
  }
  return shared;
}

function mergePublishBody(shared, target) {
  const sharedPlatformOptions =
    shared.platformOptions && typeof shared.platformOptions === "object"
      ? shared.platformOptions
      : {};
  const targetPlatformOptions =
    target.platformOptions && typeof target.platformOptions === "object"
      ? target.platformOptions
      : {};
  const platformOptions = { ...sharedPlatformOptions };
  for (const [platformKey, options] of Object.entries(targetPlatformOptions)) {
    platformOptions[platformKey] = {
      ...(sharedPlatformOptions[platformKey] || {}),
      ...(options || {}),
    };
  }
  return {
    ...shared,
    ...target,
    ...(Object.keys(platformOptions).length > 0 ? { platformOptions } : {}),
  };
}

function normalizePublishTargets(body) {
  const raw = body.platforms;
  if (raw == null) return null;
  const list = Array.isArray(raw)
    ? raw
    : String(raw)
        .split(/[,，|]/)
        .map((item) => item.trim())
        .filter(Boolean);
  if (list.length === 0) return null;

  return list
    .map((item) => {
      if (typeof item === "string") {
        return { platform: item };
      }
      if (item && typeof item === "object" && item.platform != null) {
        return { ...item };
      }
      return null;
    })
    .filter(Boolean);
}

function pickCreativeStatementFromMap(map, platformPt) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return null;
  const keys = new Set([
    platformPt,
    getCreativeStatementPlatformKey(platformPt),
  ]);
  for (const [alias, canonical] of Object.entries(PLATFORM_ALIASES)) {
    if (canonical === platformPt) keys.add(alias);
  }
  for (const key of keys) {
    if (key && map[key] != null && String(map[key]).trim() !== "") {
      return map[key];
    }
  }
  return null;
}

function pickTargetCreativeStatement(target) {
  if (!target || typeof target !== "object") return null;
  return pickBodyValue(target, [
    "creativeStatement",
    "creative-statement",
    "cs",
  ]);
}

/**
 * HTTP 创作声明解析（对齐 LocalVideoPublish 批量设置 + 单账号覆盖）
 */
export function resolveHttpPublishCreativeStatement(body, platformPt, target) {
  let raw = pickTargetCreativeStatement(target);
  if (raw == null) {
    raw = pickCreativeStatementFromMap(body.creativeStatements, platformPt);
  }
  if (raw == null) {
    raw = pickBodyValue(body, [
      "creativeStatement",
      "creative-statement",
      "cs",
    ]);
  }
  return resolveCreativeStatementForPlatform(raw, platformPt);
}

function applyHttpCreativeStatements(body, parsedValue, target = {}) {
  return {
    ...parsedValue,
    creativeStatement: resolveHttpPublishCreativeStatement(
      body,
      parsedValue.platform,
      target
    ),
  };
}

/**
 * 解析 HTTP 发布请求；支持单平台 platform 或多平台 platforms
 * @returns {{ ok: true, multi: boolean, value: object|object[] } | { ok: false, error: string }}
 */
export function parseMultiPublishRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }

  const targets = normalizePublishTargets(body);
  if (!targets || targets.length === 0) {
    const single = parsePublishRequest(body);
    if (!single.ok) return single;
    return {
      ok: true,
      multi: false,
      value: applyHttpCreativeStatements(body, single.value, body),
    };
  }

  if (body.platform != null && String(body.platform).trim() !== "") {
    return {
      ok: false,
      error: "请只使用 platform 或 platforms 其一，不要同时传",
    };
  }

  const shared = extractSharedPublishBody(body);
  const parsed = [];
  const skipped = [];

  for (let i = 0; i < targets.length; i++) {
    const merged = mergePublishBody(shared, targets[i]);
    const item = parsePublishRequest(merged);
    if (!item.ok) {
      const label =
        targets[i].platform != null ? String(targets[i].platform) : `#${i + 1}`;
      // 对于未知平台，跳过并记录，不阻断其他平台的发布
      const rawPt =
        targets[i].platform != null ? String(targets[i].platform).trim() : "";
      const canonical = resolvePublishPlatform(rawPt);
      if (rawPt && !isVideoPublishPlatform(canonical)) {
        skipped.push({ platform: rawPt, reason: item.error });
        continue;
      }
      // 非「未知平台」的错误（如缺少 phone / title 等）仍然报错
      return { ok: false, error: `平台 ${label}: ${item.error}` };
    }
    if (item.value.dir) {
      return {
        ok: false,
        error: "HTTP API 暂不支持批量目录发布，请使用 cli publish --dir",
      };
    }
    parsed.push(applyHttpCreativeStatements(body, item.value, targets[i]));
  }

  if (parsed.length === 0) {
    const names = skipped.map((s) => s.platform).join(", ");
    return {
      ok: false,
      error: `所有平台均不支持: ${names}`,
    };
  }

  const publishAtSet = new Set(
    parsed.map((item) => String(item.publishAt || "").trim()).filter(Boolean)
  );
  if (publishAtSet.size > 1) {
    return {
      ok: false,
      error: "多平台定时发布时，各平台 publishAt 必须相同",
    };
  }

  const fileSet = new Set(parsed.map((item) => String(item.file || "").trim()));
  if (fileSet.size > 1) {
    return { ok: false, error: "多平台发布需使用相同 file" };
  }

  const result = { ok: true, multi: parsed.length > 1, value: parsed };
  if (skipped.length > 0) {
    result.skipped = skipped;
  }
  return result;
}

export function publishHelpText() {
  return `
用法: <应用> cli publish [选项]

字段与 GUI「本地视频发布」弹窗一致（见 LocalVideoPublish buildVideoPayload）：

选项:
  -p, --platform <id>   平台：dy|抖音、tt|头条、ks|快手、blbl|哔哩哔哩、bjh|百家号、sph|视频号、xhs|小红书、fqsp|番茄视频
  -f, --file <path>     本地视频文件路径，或 http(s) 远程视频 URL（远程会先下载到临时目录，发布结束后自动删除）
      --dir <path>          [batch] video directory path; must be paired with --config
      --config <path>       [batch] xlsx 声明文件（列：文件名/标题/简介/标签/视频号短标题/创作声明）
      --cs, --creative-statement <val>  creative statement value for single-file mode.
                            Valid values: none | ai_generated | fiction | marketing | personal_opinion | repost | self_made_no_repost
                            (self_made_no_repost is blbl-only). Default: none.
      --cover <path>    自定义封面图片路径（抖音/快手/视频号/哔哩哔哩生效；竖封面 3:4 比例最佳，
                            抖音横封面基于竖封面自动生成；视频号仅收 jpg/png；B 站未传横版封面时复用此图）。
                            单文件模式传绝对路径；--dir 批量模式下全局覆盖 xlsx「封面」列，
                            未传时用 xlsx 每行的封面列（相对路径相对视频目录解析）
      --horizontal-cover <path>  横版自定义封面图片路径（4:3 推荐，如 1440×1080；抖音用于横版封面槽位、不裁切为 3:4；哔哩哔哩优先使用并同步 4:3/16:9 双比例；别名 --cover-horizontal）
      --phone <id>      账号手机号（与 GUI 账号树一致，可与 partition 二选一）
      --partition <p>   完整 session partition，如 persist:13800138000抖音
  -t, --title <text>    视频标题（必填）→ data.title（抖音硬限 ≤ 30 字，按字符数 1:1 计字，超出将拒绝发布）
      --description <text> 视频简介或正文 → data.description
      --short-title <text> 视频号短标题 → data.shortTitle，建议 6～16 字
      --address <name> 精确 POI 名称（抖音 / 快手 / 视频号；同名或无匹配时停止；快手可加 地区路径|地点）
      --name <n>        名称 / 任务记录名 → bookName；默认与视频文件名（无扩展名）一致
      --book-name <n>   同 --name
      --bt2 <text>      旧兼容字段：视频号作为短标题，其他平台作为简介
      --tags <text>     视频标签 → data.bq（同 --bq）。多个标签用【空格】分隔，例如 "减脂 健身 教程"。
                            【上限 4 个话题】：超过 4 个会触发 warn，agent 生成时请按相关性裁到 ≤ 4。
                            • 视频号/抖音/快手：整串拼进描述末尾；未写 # 的标签会自动补上（与 GUI 标签多选一致）。
                            • 哔哩哔哩/小红书：按空格切分为独立标签，前导 # 会被自动剥离，可省。
                            • 百家号/头条：当前代码不消费 bq，无需填。
      --publish-at <t>  一次性定时发布，格式 "YYYY-MM-DD HH:mm:ss"。创建后立即写入发布历史，
                            到点后由应用主进程调度执行；不支持每日/每周/每月循环。
      --prefer-native-schedule  配合 --publish-at，抖音和视频号立即上传并由平台定时；
                            时间使用本机时区，秒数须为 00。其他平台仍走软件定时。
                            原生设置未确认时停止，不退回立即发布。不能与草稿模式同时使用。
      --show            （已忽略）CLI 不显示自动化窗口
      --no-close-window 发布后不自动关窗（仅 GUI 显示窗口时有效；CLI 始终后台运行）
      --draft           显式发布到草稿箱（小红书点「暂存离开」）。若账号在 GUI「媒体平台管理」
                            里开启了「默认发布到草稿」，即使不加该参数也会自动走草稿。
      --no-download     快手专用：取消勾选「允许下载此作品」并校验终态（其它平台忽略；
                            取消未确认会中止发布，宁可不发不可漏禁下载红线）
      --collection <name>  抖音/小红书专用：将视频添加到指定已有合集（按完整名称精确匹配并回读校验，
                           其它平台忽略；无合集/未找到/同名歧义/回读不一致时中止发布）
      --sph-product-id <id>   视频号商品上架（快捷参数，等价于 product + 商品编号）
      --sph-drama-id <name>   视频号挂载小程序短剧。值为短剧「名称」而非编号（发布页按名称搜索），
                                如 --sph-drama-id 泳陷错恋；传数字编号会搜不到。
      --sph-series-id <name>  视频号挂载剧集（视频号原生剧集，区别于小程序短剧）。同样传「名称」而非编号。
      --sph-link-type <type>  视频号链接类型：none | product | mini_drama | sph_series（也接受 drama / 短剧 / series / 剧集）；传给其他平台时忽略
      --sph-link-value <v>    视频号链接值：商品编号，或短剧/剧集名称；只传该参数时默认按商品上架
      --dy-product-url <url>  抖音商品挂车（快捷参数，等价于 --dy-link-type product --dy-link-value <url>）。
                                必须粘贴完整商品链接；抖音商品挂车还需 --short-title 商品短标题（≤10 字）。
      --dy-link-type <t>      抖音链接类型：none | product
      --dy-link-value <v>     抖音链接值：商品链接 URL
      --ks-product-name <n>   快手商品挂车（快捷参数）。值为「货架中已存在的商品完整名称」，
                                不是商品 ID（发布页按名称搜索）。等价于 --ks-link-type product --ks-link-value <名称>
      --ks-link-type <t>      快手链接类型：none | product
      --ks-link-value <v>     快手链接值：货架商品完整名称
  -h, --help            显示帮助

退出码 (单文件): 0 成功, 1 异常, 2 参数错误, 3 任务失败（上传未成功）, 4 结果待核对（含已转存草稿需检查）, 5 登录态失效需重登, 6 用户关闭窗口跳过发布
退出码 (批量 --dir): 0 全部成功, 1 部分失败, 2 全部失败, 4 结果待核对, 5 需重新登录

示例:
  matrixmedia.exe cli publish -p dy --phone 13800138000 -f C:\\\\v.mp4 -t "我的视频标题" --tags "#减脂 #健身"
  electron . cli publish -p dy --phone 13800138000 -f ./a.mp4 --name "任务A" -t "标题" --tags "#标签1 #标签2"
  # 视频号用 --short-title，其他平台用 --description：
  matrixmedia cli publish -p sph --phone 13800138000 -f ./v.mp4 \\\\
    -t "新手第一天跑步就坚持 5 公里是什么体验" \\\\
    --description "第一次跑步的完整过程" \\\\
    --short-title "5公里新手挑战" \\\\
    --tags "跑步 新手 减脂" \\
    --sph-product-id 10000591263144 --draft
  # 视频号挂载小程序短剧（短剧名称取自视频号发布页「选择需要关联的短剧」列表，如 泳陷错恋；失败会自动转存草稿）：
  matrixmedia cli publish -p sph --phone 13800138000 -f ./v.mp4 \\\\
    -t "短剧第一集" --draft --sph-drama-id 泳陷错恋
  # 视频号挂载剧集（剧集名称取自发布页剧集列表；与小程序短剧互斥，一次只挂一种）：
  matrixmedia cli publish -p sph --phone 13800138000 -f ./v.mp4 \\\\
    -t "短剧第一集" --draft --sph-series-id 天作剧场
  # 哔哩哔哩独立标签控件，空格分隔、是否带 # 都可：
  matrixmedia cli publish -p blbl --phone 13800138000 -f ./v.mp4 -t "标题" --tags "游戏 解说 开黑"
  # 一次性定时发布：必须提供实际视频、标题、账号等完整发布参数
  matrixmedia cli publish -p dy --phone 13800138000 -f ./v.mp4 -t "标题" --publish-at "2026-05-05 20:30:00"
  # batch publish with xlsx config:
  matrixmedia cli publish -p dy --phone 13800138000 --dir ./videos --config ./videos/batch.xlsx
`.trim();
}

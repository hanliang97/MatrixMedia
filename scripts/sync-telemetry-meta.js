"use strict";

/**
 * 打开统计累计总数对账（events.json → meta.json）
 *
 * 背景：meta.json 的累计总数（total）由 v0.13.0 及以上客户端在启动时 +1 维护，
 * 老版本客户端（≤0.12.x）只追加 events.json，从不更新 meta.json。
 * 只要没有新版本客户端启动，官网「累计打开次数」就会冻结。
 *
 * 本脚本做服务端对账：统计 events.json 中 ts 晚于 meta.updated 的事件数 N，
 * 执行 total += N、updated = 最新事件 ts，使累计数与客户端版本解耦。
 *
 * 说明：
 * - events.json 是最近 5000 条的滚动窗口。若两次对账之间事件超过 5000 条，
 *   被裁剪掉的早期事件会漏计。每日运行的频率（日均约 20 条）下不会触发。
 * - 只 PATCH meta.json 一个文件，与客户端写 events.json 不发生文件级冲突。
 * - meta.updated 缺失时不补历史（无法区分哪些事件已计入），只锚定基准时间，
 *   避免重复计数。
 *
 * Token 来源优先级（与 sync-requirements.js 一致）：
 *   1. 环境变量 MATRIXMEDIA_GIST_TOKEN
 *   2. scripts/telemetry-secret.json（gitignored）
 *   3. src/main/services/telemetrySecret.generated.js（构建期生成，gitignored）
 *   4. ~/.matrixmedia/gist-token
 *
 * 用法：
 *   node scripts/sync-telemetry-meta.js          # 对账并写入
 *   node scripts/sync-telemetry-meta.js --dry    # 只看会改什么，不写入
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");

const ROOT = path.resolve(__dirname, "..");
const GIST_FILENAME = "events.json";
const META_FILENAME = "meta.json";
const DEFAULT_GIST_ID = "9bd67e622baa655abf30cc151f0fcf5a";

const DRY = process.argv.includes("--dry");

// -------- 配置读取 --------

function readEnv(name) {
  const v = process.env[name];
  return v && String(v).trim() ? String(v).trim() : "";
}

function readTelemetrySecretJson() {
  try {
    const p = path.join(ROOT, "scripts", "telemetry-secret.json");
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function readGeneratedSecret() {
  try {
    const p = path.join(
      ROOT,
      "src",
      "main",
      "services",
      "telemetrySecret.generated.js"
    );
    const src = fs.readFileSync(p, "utf8");
    const grab = (k) => {
      const m = src.match(new RegExp(`${k}\\s*=\\s*"([^"]*)"`));
      return m ? m[1] : "";
    };
    return { gistId: grab("GIST_ID"), gistToken: grab("GIST_TOKEN") };
  } catch {
    return {};
  }
}

function readTokenFile() {
  try {
    const p = path.join(os.homedir(), ".matrixmedia", "gist-token");
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8").trim();
  } catch {}
  return "";
}

function getConfig() {
  const local = readTelemetrySecretJson();
  const generated = readGeneratedSecret();
  return {
    gistId:
      readEnv("MATRIXMEDIA_GIST_ID") ||
      local.gistId ||
      generated.gistId ||
      DEFAULT_GIST_ID,
    token:
      readEnv("MATRIXMEDIA_GIST_TOKEN") ||
      local.gistToken ||
      local.gist_token ||
      generated.gistToken ||
      readTokenFile(),
  };
}

// -------- GitHub API --------

function githubRequest(pathname, token, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: "api.github.com",
        path: pathname,
        method,
        headers: {
          "User-Agent": "MatrixMedia-sync-telemetry-meta",
          Accept: "application/vnd.github+json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          if (res.statusCode >= 400) {
            reject(
              new Error(
                `GitHub API ${res.statusCode} ${pathname}: ${
                  (json && json.message) || data.slice(0, 200)
                }`
              )
            );
          } else {
            resolve(json);
          }
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// -------- 对账逻辑 --------

function parseJsonSafe(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

async function main() {
  const { gistId, token } = getConfig();
  if (!token) {
    throw new Error(
      "未找到 Gist Token（env MATRIXMEDIA_GIST_TOKEN / scripts/telemetry-secret.json / telemetrySecret.generated.js / ~/.matrixmedia/gist-token）"
    );
  }

  console.log("读取 Gist ...");
  const gist = await githubRequest(`/gists/${gistId}`, token);
  const files = (gist && gist.files) || {};

  const eventsFile = files[GIST_FILENAME];
  const events = eventsFile && eventsFile.content
    ? parseJsonSafe(eventsFile.content, [])
    : [];
  if (!Array.isArray(events) || events.length === 0) {
    console.log("events.json 为空或不存在，无需对账。");
    return;
  }

  const metaFile = files[META_FILENAME];
  const meta = metaFile && metaFile.content
    ? parseJsonSafe(metaFile.content, {})
    : {};
  const baseTotal =
    meta && Number.isFinite(meta.total) ? meta.total : events.length;
  const lastCounted = meta && typeof meta.updated === "string" ? meta.updated : "";

  // ISO 时间字符串可直接按字典序比较
  const latestTs = events.reduce(
    (max, e) => (e && typeof e.ts === "string" && e.ts > max ? e.ts : max),
    ""
  );

  let added = 0;
  if (lastCounted) {
    added = events.filter(
      (e) => e && typeof e.ts === "string" && e.ts > lastCounted
    ).length;
  } else {
    console.warn(
      "  ⚠️ meta.updated 缺失，本次只锚定基准时间不补历史（避免重复计数）"
    );
  }

  const nextTotal = baseTotal + added;
  const nextUpdated = latestTs || lastCounted || new Date().toISOString();

  console.log(`  当前 total=${baseTotal}，基准时间=${lastCounted || "(无)"}`);
  console.log(`  未计入事件 ${added} 条 → 新 total=${nextTotal}`);

  if (added === 0 && lastCounted && nextUpdated <= lastCounted) {
    console.log("无变化，跳过写入。");
    return;
  }

  if (DRY) {
    console.log(
      `[dry] 不写入，预览：{ total: ${nextTotal}, updated: "${nextUpdated}" }`
    );
    return;
  }

  console.log("写入 meta.json ...");
  await githubRequest(`/gists/${gistId}`, token, "PATCH", {
    files: {
      [META_FILENAME]: {
        content: JSON.stringify({ total: nextTotal, updated: nextUpdated }, null, 2),
      },
    },
  });
  console.log(
    `✅ 累计总数对账完成：${baseTotal} → ${nextTotal}（官网有 5 分钟 raw 缓存，稍后可见）`
  );
}

main().catch((e) => {
  console.error("❌ 累计总数对账失败:", e.message || e);
  process.exit(1);
});

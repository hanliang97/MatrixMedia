"use strict";

require("@babel/register")({
  extensions: [".js"],
  ignore: [/node_modules/],
  presets: [["@babel/preset-env", { targets: { node: "20" }, modules: "commonjs" }]],
});

const assert = require("assert");
const { resolveRouteModuleKey } = require("../src/shared/routeModuleKey.js");

assert.strictEqual(
  resolveRouteModuleKey({ path: "/data-stats", redirect: "/data-stats" }),
  "dataStats"
);
assert.strictEqual(
  resolveRouteModuleKey({ path: "/data-stats/group/group-a", meta: { navModule: "dataStats" } }),
  "dataStats"
);
assert.strictEqual(
  resolveRouteModuleKey({ path: "/accountManager/group-a", redirect: "accountManager" }),
  "accountManager"
);
assert.strictEqual(
  resolveRouteModuleKey({ path: "/reports", meta: { navModule: "reports" } }),
  "reports"
);
assert.strictEqual(
  resolveRouteModuleKey({ path: "/data-stats-archive", meta: { navModule: "archive" } }),
  "archive"
);

console.log("routeModuleKey: ok");

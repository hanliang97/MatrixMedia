const assert = require("assert");
const {
  compareGroups,
  buildGroupOrderMap,
  sortGroupRoutes,
  buildGroupOrderUpdates,
  extractGroupKey,
} = require("../src/shared/accountGroupOrder.js");

assert.strictEqual(compareGroups("b", 1, "a", 0), 1);
assert.strictEqual(compareGroups("a", null, "b", null) < 0, true);

// 新模型以 group 为准。让排序与字母序相反，避免忽略 groupOrder 时也通过。
const raw = {
  "2024-01-01": [
    { group: "group-a", phone: "group-a-one", groupOrder: 1, id: 1 },
    { group: "group-b", phone: "group-b-two", groupOrder: 0, id: 2 },
  ],
  "2024-01-02": [
    { group: "group-a", phone: "group-a-three", groupOrder: 1, id: 3 },
  ],
};
const map = buildGroupOrderMap(raw);
assert.deepStrictEqual(map, { "group-a": 1, "group-b": 0 });

const routes = sortGroupRoutes(
  [
    { path: "/accountManager/group-a", meta: { title: "group-a", phone: "group-a" } },
    { path: "/accountManager/group-b", meta: { title: "group-b", phone: "group-b" } },
  ],
  map
);
assert.deepStrictEqual(routes.map(extractGroupKey), ["group-b", "group-a"]);

// 拖动分组后，同组不同日期的账号都要更新；顺序不变时不写回。
assert.deepStrictEqual(buildGroupOrderUpdates(raw, ["group-b", "group-a"]), []);
const updates = buildGroupOrderUpdates(raw, ["group-a", "group-b"]);
assert.deepStrictEqual(updates.sort((a, b) => a.id - b.id), [
  { id: 1, date: "2024-01-01", groupOrder: 0 },
  { id: 2, date: "2024-01-01", groupOrder: 1 },
  { id: 3, date: "2024-01-02", groupOrder: 0 },
]);

// 旧记录缺少 group，phone 的首个连字符之前才是分组名。
const legacy = {
  "2024-01-01": [
    { phone: "group-a", groupOrder: 1, id: 1 },
    { phone: "group-b", groupOrder: 1, id: 2 },
  ],
};
assert.deepStrictEqual(buildGroupOrderMap(legacy), { group: 1 });
assert.strictEqual(buildGroupOrderUpdates(legacy, ["group"]).length, 2);

console.log("accountGroupOrder: ok");

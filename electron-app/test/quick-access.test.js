const test = require("node:test");
const assert = require("node:assert/strict");
const defaults = require("../electron/default-quick-links.json");
const model = require("../src/quick-access-model");
const { createQuickAccessService } = require("../electron/quick-access");

function fixture(quickLinks, bookmarkLibrary) {
  let config = { quickLinks, quickLinksSeeded: true, bookmarkLibrary };
  const opened = [];
  const service = createQuickAccessService({
    read: () => structuredClone(config),
    write: (patch) => { config = { ...config, ...patch }; },
  }, {
    openExternal: async (target) => { opened.push(target); },
    openPath: async (target) => { opened.push(target); return ""; },
  }, {});
  return { service, opened, config: () => config };
}

test("existing configurations gain purpose search without overwriting saved content", () => {
  const legacy = defaults.map(({ aliases, ...entry }) => ({ ...entry, description: "" }));
  const concur = legacy.find((item) => item.name === "Concur");
  concur.description = "我自己的财务说明";
  concur.clickCount = 17;
  concur.pinned = true;
  const { service, config } = fixture(legacy);
  const links = service.list();
  assert.equal(model.filterLinks(links, { query: "报销" })[0].name, "Concur");
  assert.ok(model.filterLinks(links, { query: "订餐" }).some((item) => item.name === "工作餐系统"));
  assert.equal(model.filterLinks(links, { query: "找人" })[0].name, "通讯录");
  assert.equal(links.find((item) => item.name === "Concur").description, "我自己的财务说明");
  assert.equal(links.find((item) => item.name === "Concur").clickCount, 17);
  assert.deepEqual(config().quickLinks, legacy);
  const saved = links.find((item) => item.name === "Concur");
  service.update(saved.id, { ...saved, aliases: ["财务中心"] });
  assert.deepEqual(service.list().find((item) => item.id === saved.id).aliases, ["财务中心"]);
});

test("name and alias matches precede description and URL matches under every sort", () => {
  const links = [
    { name: "网址命中", path: "https://example.com/报销", pinned: true, clickCount: 99 },
    { name: "说明命中", path: "/a", description: "用于报销", pinned: true },
    { name: "Concur", path: "/b", aliases: ["报销"] },
  ];
  for (const sort of ["pinned", "clicks", "name", "recent"]) {
    assert.deepEqual(model.filterLinks(links, { query: " 报销 ", sort }).map((item) => item.name), ["Concur", "说明命中", "网址命中"]);
  }
  assert.equal(model.filterLinks(links, { query: "报销", filter: "pinned" }).length, 2);
});

test("duplicate destinations keep searchable names and collapse only in search", () => {
  const { service } = fixture(defaults);
  const links = service.list().filter((item) => ["偏差(DevCom)", "Dev@com"].includes(item.name));
  assert.equal(model.filterLinks(links).length, 2);
  for (const query of ["偏差", "DevCom", "DEV@COM", "devacom.intranet"]) {
    assert.equal(model.filterLinks(links, { query }).length, 1);
  }
  const distinctApps = ["?app=one", "?app=two", "#one", "#two"].map((suffix) => ({ name: "业务入口", path: `https://example.com/${suffix}` }));
  assert.equal(model.filterLinks(distinctApps, { query: "业务" }).length, 4);
});

test("aliases persist across add, update, open, and a service restart", async () => {
  const { service, config, opened } = fixture([]);
  const created = service.add({ name: "自定义", path: "https://example.com", aliases: "费用， 报销,费用" }).find((item) => !item.detected);
  assert.deepEqual(created.aliases, ["费用", "报销"]);
  service.update(created.id, { name: "自定义二", path: created.path });
  await service.open(created.id);
  const restarted = fixture(config().quickLinks, config().bookmarkLibrary).service;
  const found = model.filterLinks(restarted.list(), { query: "报销" })[0];
  assert.equal(found.name, "自定义二");
  assert.equal(found.clickCount, 1);
  assert.deepEqual(opened, [created.path]);
  restarted.update(found.id, { name: found.name, path: found.path, aliases: "" });
  assert.equal(model.filterLinks(restarted.list(), { query: "报销" }).length, 0);
});

test("card subtitles keep useful labels while the original destination stays intact", () => {
  assert.equal(model.subtitle({ description: "预订工作餐", path: "https://example.com/long" }), "预订工作餐");
  assert.equal(model.subtitle({ path: "https://example.com/long?app=abc#page" }), "example.com");
  assert.equal(model.subtitle({ path: "C:\\Users\\Me\\Documents\\" }), "Documents");
  assert.equal(model.subtitle({ path: "/Users/me/工作资料/" }), "工作资料");
  assert.equal(model.subtitle({ path: "\\\\server\\share\\文档" }), "文档");
});

import test from "node:test";
import assert from "node:assert/strict";
import { BrowserManager, visibleItems, reconcileSelection, groupSavedItems } from "../lib/browser.js";
import { matchPreviews, planPreviewWrite } from "../lib/previews.js";

function fixture({ saveFails = false, navigateAfterSave = false } = {}) {
  const tabs = new Map([
    [1, { id: 1, windowId: 10, index: 0, url: "https://one.test/", title: "One", active: true, pinned: false }],
    [2, { id: 2, windowId: 10, index: 1, url: "https://two.test/", title: "Two", active: false, pinned: true }]
  ]);
  const created = [], saved = [];
  const api = {
    runtime: { getURL: (file) => `chrome-extension://test/${file}` },
    storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    tabs: {
      get: async (id) => { if (!tabs.has(id)) throw new Error("No tab"); return { ...tabs.get(id) }; },
      remove: async (id) => tabs.delete(id),
      query: async () => [...tabs.values()],
      create: async (props) => { created.push(props); return props; }
    },
    windows: {
      get: async (id) => { if (![10, 20].includes(id)) throw new Error("No destination"); return { id, type: "normal", incognito: false }; },
      getAll: async () => [{ id: 10, type: "normal", tabs: [...tabs.values()] }],
      create: async (props) => { created.push(props); return { id: 20 }; }
    }
  };
  const library = {
    names: async () => ({}),
    save: async (record) => {
      if (saveFails) throw new Error("Quota exceeded");
      saved.push(record);
      if (navigateAfterSave) tabs.get(1).url = "https://new.test/";
    },
    list: async () => [{ id: "a", url: "https://saved.test/a", title: "A" }, { id: "b", url: "https://saved.test/b", title: "B" }]
  };
  let captures = [];
  const previewStore = {
    forTabs: async (tabs) => matchPreviews(captures, tabs),
    put: async (tab, screenshot, activeTabs) => {
      captures = planPreviewWrite(captures, { key: `${tab.id}|${tab.url}`, url: tab.url, screenshot }, activeTabs);
    }
  };
  return { manager: new BrowserManager(api, library, previewStore), api, tabs, created, saved, previewStore, library };
}

test("filtered selection cannot include hidden items", () => {
  const items = [{ id: 1, title: "Alpha", url: "https://a/", windowId: 1, index: 0 },
    { id: 2, title: "Beta", url: "https://b/", windowId: 2, index: 0 }];
  assert.deepEqual([...reconcileSelection(new Set([1, 2]), visibleItems(items, { query: "alpha" }))], [1]);
  assert.deepEqual(visibleItems(items, { windowId: "2" }).map((item) => item.id), [2]);
});
test("topic saving uses page titles only and never reads screenshots, saves links or closes pinned tabs", async () => {
  const { manager, tabs, saved, library } = fixture();
  const titles = [];
  library.saveTopic = async (title) => { titles.push(title); return { title }; };
  manager.getPreview = async () => { throw new Error("Topics must not read screenshots"); };
  tabs.get(1).url = "edge://settings/";
  const targets = [1, 2].map((id) => ({ id, url: tabs.get(id).url, title: "Stale custom name" }));
  const results = await manager.topicBatch(targets);
  assert(results.every((result) => result.ok));
  assert.deepEqual(titles, ["One", "Two"]);
  assert.equal(tabs.size, 2);
  assert.equal(saved.length, 0);
});
test("topic batches report navigation and storage failures without changing tabs", async () => {
  const { manager, tabs, library } = fixture();
  const targets = [1, 2].map((id) => ({ ...tabs.get(id) }));
  tabs.get(1).url = "https://changed.test/";
  library.saveTopic = async () => { throw new Error("Topic quota failure"); };
  const results = await manager.topicBatch(targets);
  assert.match(results[0].error, /navigated/);
  assert.match(results[1].error, /quota failure/);
  assert.equal(tabs.size, 2);
});
test("text-only topic search/sort and selection pruning do not require a URL", () => {
  const topics = [
    { id: "one", title: "Alpha", updatedAt: "2026-01-01" },
    { id: "two", title: "Beta", updatedAt: "2026-02-01" },
    { id: "three", title: "Alpha", updatedAt: "2026-03-01" }
  ];
  assert.equal(visibleItems(topics, { query: "undefined" }).length, 0);
  assert.deepEqual(visibleItems(topics, { sort: "newest" }).map((topic) => topic.id), ["three", "two", "one"]);
  assert.equal(visibleItems(topics, { sort: "title" }).length, 3);
  assert.deepEqual([...reconcileSelection(new Set(["one", "two"]), visibleItems(topics, { query: "beta" }))], ["two"]);
});
test("category filtering prunes hidden selections including legacy uncategorised links", () => {
  const items = [{ id: "a", title: "A", url: "https://a/", categoryId: "work" },
    { id: "b", title: "B", url: "https://b/", categoryId: "personal" },
    { id: "c", title: "C", url: "https://c/" }];
  const visible = visibleItems(items, { categoryId: "personal", sort: "title" });
  assert.deepEqual([...reconcileSelection(new Set(["a", "b", "c"]), visible)], ["b"]);
  assert.deepEqual(visibleItems(items, { categoryId: "uncategorised" }).map((item) => item.id), ["c"]);
});
test("saved groups segregate cards in category order and preserve sorting within each category", () => {
  const categories = [{ id: "work", name: "Work" }, { id: "personal", name: "Personal" },
    { id: "uncategorised", name: "Uncategorised" }, { id: "custom", name: "Research" },
    { id: "empty", name: "Empty category" }];
  const items = [
    { id: "p", title: "Alpha", categoryId: "personal", url: "https://p/" },
    { id: "w2", title: "Zulu", categoryId: "work", url: "https://w2/" },
    { id: "u", title: "Legacy", url: "https://u/" },
    { id: "c", title: "Research", categoryId: "custom", url: "https://c/" },
    { id: "w1", title: "Beta", categoryId: "work", url: "https://w1/" }
  ];
  const groups = groupSavedItems(visibleItems(items, { sort: "title" }), categories);
  assert.deepEqual(groups.map((group) => [group.name, group.items.map((item) => item.id)]),
    [["Work", ["w1", "w2"]], ["Personal", ["p"]], ["Uncategorised", ["u"]], ["Research", ["c"]]]);
  assert.deepEqual(items.map((item) => item.id), ["p", "w2", "u", "c", "w1"]);
  assert.equal(new Set(groups.flatMap((group) => group.items.map((item) => item.id))).size, items.length);
});
test("search and category filters hide empty groups and prune selection in displayed order", () => {
  const categories = [{ id: "work", name: "Work" }, { id: "personal", name: "Personal" }];
  const items = [
    { id: "p", title: "Keep personal", categoryId: "personal" },
    { id: "w1", title: "Keep work", categoryId: "work" },
    { id: "w2", title: "Hidden", categoryId: "work" }
  ];
  const groups = groupSavedItems(visibleItems(items, { query: "keep", sort: "title" }), categories);
  const shown = groups.flatMap((group) => group.items);
  assert.deepEqual([...reconcileSelection(new Set(["p", "w1", "w2"]), shown)], ["p", "w1"]);
  assert.deepEqual(shown.map((item) => item.id), ["w1", "p"]);
  assert.deepEqual(groupSavedItems(visibleItems(items, { categoryId: "personal" }), categories)
    .map((group) => group.name), ["Personal"]);
  assert.deepEqual(groupSavedItems([], categories), []);
  assert.throws(() => groupSavedItems([{ categoryId: "missing" }], categories), /unavailable category/);
});
test("Save and Save & Close pass the selected category to durable persistence", async () => {
  for (const action of ["save", "save-close"]) {
    const { manager, tabs, saved } = fixture();
    const result = await manager.tabBatch(action, [{ id: 1, url: tabs.get(1).url }], { categoryId: "personal" });
    assert.equal(result[0].ok, true);
    assert.equal(saved[0].categoryId, "personal");
    assert.equal(tabs.has(1), action === "save");
  }
});
test("a removed category cannot close a tab through Save & Close", async () => {
  const { manager, tabs, library } = fixture();
  library.save = async () => { throw new Error("Saved link refers to a category that no longer exists."); };
  const result = await manager.tabBatch("save-close", [{ id: 1, url: tabs.get(1).url }], { categoryId: "deleted" });
  assert.equal(result[0].ok, false);
  assert.match(result[0].error, /category that no longer exists/);
  assert(tabs.has(1));
});
test("save and close leaves tab open on persistence failure", async () => {
  const { manager, tabs } = fixture({ saveFails: true });
  const results = await manager.tabBatch("save-close", [{ id: 1, url: tabs.get(1).url }]);
  assert(tabs.has(1));
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /Quota exceeded/);
});
test("navigation after save cannot close newly unsaved page", async () => {
  const { manager, tabs, saved } = fixture({ navigateAfterSave: true });
  const results = await manager.tabBatch("save-close", [{ id: 1, url: tabs.get(1).url }]);
  assert.equal(saved.length, 1);
  assert(tabs.has(1));
  assert.match(results[0].error, /Saved, but not closed.*navigated/);
});
test("pinned tabs close only with explicit override", async () => {
  const { manager, tabs } = fixture();
  const target = { id: 2, url: tabs.get(2).url };
  assert.equal((await manager.tabBatch("close", [target]))[0].ok, false);
  assert(tabs.has(2));
  assert.equal((await manager.tabBatch("close", [target], { overridePinned: true }))[0].ok, true);
  assert(!tabs.has(2));
});
test("save does not close and unsupported schemes cannot be saved", async () => {
  const { manager, tabs, saved } = fixture();
  assert.equal((await manager.tabBatch("save", [{ id: 1, url: tabs.get(1).url }]))[0].ok, true);
  assert(tabs.has(1));
  tabs.get(2).url = "edge://settings";
  assert.equal((await manager.tabBatch("save", [{ id: 2, url: tabs.get(2).url }]))[0].ok, false);
  assert.equal(saved.length, 1);
});
test("open uses one new window and retains display order", async () => {
  const { manager, created } = fixture();
  const result = await manager.openSaved(["b", "a"], "new");
  assert(result.every((item) => item.ok));
  assert.deepEqual(created, [{ url: "https://saved.test/b", type: "normal" },
    { windowId: 20, url: "https://saved.test/a", active: false }]);
});
test("disappearing destination does not silently create another window", async () => {
  const { manager, api, created } = fixture();
  let gets = 0;
  api.windows.get = async () => { if (++gets > 1) throw new Error("Destination disappeared"); return { id: 10, type: "normal" }; };
  api.windows.getAll = async () => [];
  const result = await manager.openSaved(["a", "b"], "10");
  assert(result.every((item) => !item.ok));
  assert.equal(created.length, 0);
});
test("manual capture user activation cancels and prevents restoration", () => {
  const { manager } = fixture();
  manager.captureRun = { expected: new Map([[10, 1]]), expectedFocus: 10 };
  manager.observeActivation({ windowId: 10, tabId: 2 });
  assert.equal(manager.captureRun.cancelled, true);
  assert.equal(manager.captureRun.interrupted, true);
});
test("concurrent preview writes and invalidation cannot lose unrelated entries", async () => {
  const { manager, api } = fixture();
  let previewStatuses = {};
  api.storage.session.get = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { previewStatuses: structuredClone(previewStatuses) };
  };
  api.storage.session.set = async (value) => { previewStatuses = structuredClone(value.previewStatuses); };
  await Promise.all([
    manager.putPreview({ id: 1, url: "https://one/" }, null, "Missing"),
    manager.putPreview({ id: 2, url: "https://two/" }, null, "Missing"),
    manager.invalidate(1)
  ]);
  assert.equal(previewStatuses[1], undefined);
  assert.equal(previewStatuses[2].url, "https://two/");
});
test("manual capture does not force a maximized window into normal state", async () => {
  const { manager, api, tabs } = fixture();
  for (const tab of tabs.values()) tab.status = "complete";
  const updates = [];
  api.windows.getAll = async () => [{ id: 10, focused: true, state: "maximized", type: "normal", tabs: [...tabs.values()] }];
  api.windows.update = async (id, properties) => updates.push(properties);
  api.tabs.query = async ({ active } = {}) => [...tabs.values()].filter((tab) => !active || tab.active);
  api.tabs.update = async (id) => {
    for (const tab of tabs.values()) tab.active = tab.id === id;
  };
  manager.captureOne = async () => {};
  const results = await manager.captureBatch([{ ...tabs.get(2) }]);
  assert.equal(results[0].ok, true);
  assert(updates.every((properties) => properties.state === undefined));
  assert.equal(tabs.get(1).active, true);
});
test("user changes during manual capture stop the batch without restoring over them", async () => {
  const { manager, api, tabs } = fixture();
  const activations = [];
  api.windows.update = async () => {};
  api.tabs.update = async (id) => {
    activations.push(id);
    manager.observeActivation({ windowId: 10, tabId: 1 });
  };
  const results = await manager.captureBatch([{ ...tabs.get(2) }]);
  assert.equal(results[0].ok, false);
  assert.deepEqual(activations, [2]);
});

test("failed refresh and navigation do not destroy the last successful URL capture", async () => {
  const { manager, api, tabs } = fixture();
  const tab = { ...tabs.get(1) };
  const screenshot = { url: tab.url, capturedAt: "2026-01-01T00:00:00.000Z", dataUrl: "fixture" };
  await manager.putPreview(tab, screenshot, "Captured");
  await manager.putPreview(tab, null, "Capture Failed", "Page was inactive.");
  assert.deepEqual(await manager.getPreview(tab), screenshot);
  await manager.invalidate(tab.id);
  assert.deepEqual(await manager.getPreview(tab), screenshot);
  tabs.get(1).url = "https://changed.test/";
  assert.equal((await manager.inventory()).tabs.find((item) => item.id === 1).screenshot, null);
  tabs.get(1).url = tab.url;
  assert.deepEqual((await manager.inventory()).tabs.find((item) => item.id === 1).screenshot, screenshot);
});

test("live capture survives manager restart and session metadata loss", async () => {
  const { manager, api, tabs, library, previewStore } = fixture();
  const tab = { ...tabs.get(1) };
  const screenshot = { url: tab.url, capturedAt: "2026-01-01T00:00:00.000Z", dataUrl: "fixture" };
  await manager.putPreview(tab, screenshot, "Captured");
  const restarted = new BrowserManager(api, library, previewStore);
  assert.deepEqual((await restarted.inventory()).tabs.find((item) => item.id === tab.id).screenshot, screenshot);
  tabs.delete(1);
  tabs.set(42, { ...tab, id: 42 });
  assert.deepEqual(await restarted.getPreview(tabs.get(42)), screenshot);
});

test("dashboard inventory sends live image metadata without oversized message payloads", async () => {
  const { manager, tabs } = fixture();
  const tab = { ...tabs.get(1) };
  const screenshot = { url: tab.url, capturedAt: "2026-01-01T00:00:00.000Z", dataUrl: "fixture", width: 1, height: 1 };
  await manager.putPreview(tab, screenshot, "Captured");
  const metadata = (await manager.inventory(null, false)).tabs.find((item) => item.id === tab.id).screenshot;
  assert.equal(metadata.dataUrl, undefined);
  assert.equal(metadata.previewKey, `${tab.id}|${tab.url}`);
  assert.equal(metadata.capturedAt, screenshot.capturedAt);
});

test("custom URL names appear in open inventory and searches", async () => {
  const { manager, library } = fixture();
  library.names = async () => ({ "https://one.test/": "My research" });
  const { tabs } = await manager.inventory();
  assert.equal(tabs[0].title, "My research");
  assert.equal(visibleItems(tabs, { query: "research" }).length, 1);
  assert.equal(visibleItems(tabs, { query: "One" })[0].title, "My research");
});

import { chromium } from "playwright";
import { readFile, writeFile, mkdir, cp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";

const root = process.cwd();
const resultsDir = path.join(root, "test-results");
await mkdir(resultsDir, { recursive: true });
const runDir = await import("node:fs/promises").then((fs) => fs.mkdtemp(path.join(os.tmpdir(), "edge-tab-manager-test-")));
const extension = path.join(runDir, "extension");
await mkdir(extension);
for (const name of ["manifest.json", "background.js", "dashboard.html", "dashboard.css", "dashboard.js", "lib", "icons"]) {
  await cp(path.join(root, name), path.join(extension, name), { recursive: true });
}
// Test-only copy grants hosts at install. Shipped manifest retains optional access.
const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8"));
manifest.host_permissions = ["<all_urls>"];
await writeFile(path.join(extension, "manifest.json"), JSON.stringify(manifest));
const server = createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!doctype html><title>Fixture ${req.url}</title><body style="background:#eee8da;font-family:Georgia;padding:50px"><h1>Fixture ${req.url}</h1><p>Dedicated Edge Tab Manager test page.</p></body>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let context;
const report = { startedAt: new Date().toISOString(), browser: "Microsoft Edge", isolatedProfile: true,
  permissions: "Test copy grants <all_urls> at install; shipped manifest uses optional access.", checks: [] };
function passed(name) { report.checks.push(name); console.log(`PASS: ${name}`); }
try {
  context = await chromium.launchPersistentContext(path.join(runDir, "profile"), {
    channel: "msedge", headless: false, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run", "--disable-features=msEdgeSidebarV2"]
  });
  report.version = context.browser()?.version() || "See executable version";
  const worker = context.serviceWorkers().find((item) => item.url().endsWith("/background.js")) ||
    await context.waitForEvent("serviceworker", { predicate: (item) => item.url().endsWith("/background.js"), timeout: 30_000 });
  const extensionId = new URL(worker.url()).host;
  const fixture = await context.newPage();
  await fixture.goto(`${base}/one`);
  const dashboard = await context.newPage();
  const errors = [];
  dashboard.on("pageerror", (error) => errors.push(error.message));
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dashboard.locator(".card").first().waitFor();
  const call = (command, payload = {}) => dashboard.evaluate(async ({ command, payload }) => {
    const result = await chrome.runtime.sendMessage({ command, ...payload });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }, { command, payload });
  const waitState = async (predicate) => {
    let last;
    for (let attempt = 0; attempt < 100; attempt++) {
      last = await call("state");
      if (predicate(last)) return last;
      await dashboard.waitForTimeout(50);
    }
    throw new Error(`Timed out waiting for extension state. Last operation: ${JSON.stringify(last.operation)}`);
  };
  let state = await call("state");
  assert(state.tabs.some((tab) => tab.url === `${base}/one`));
  assert(!state.tabs.some((tab) => tab.url.includes("dashboard.html")));
  passed("Actual Edge extension inventory and dashboard exclusion");
  const win2 = await dashboard.evaluate((url) => chrome.windows.create({ url, type: "normal" }), `${base}/two`);
  const win3 = await dashboard.evaluate((url) => chrome.windows.create({ url, type: "normal" }), `${base}/three`);
  await dashboard.waitForTimeout(1200);
  state = await call("state");
  assert(state.windows.length >= 3);
  passed("Three normal Edge windows enumerated");
  await dashboard.bringToFront();
  const target = state.tabs.find((tab) => tab.url === `${base}/one`);
  assert(target);
  const topicTarget = state.tabs.find((tab) => tab.url === `${base}/three`);
  await dashboard.locator(`.card[data-id="${target.id}"] input[type="checkbox"]`).check();
  await dashboard.locator(`.card[data-id="${topicTarget.id}"] input[type="checkbox"]`).check();
  await dashboard.locator("#save-topics").click();
  state = await waitState((state) => state.topics.length === 2 && state.operation?.status === "done");
  assert.equal(state.saved.length, 0);
  assert(state.tabs.some((tab) => tab.id === target.id) && state.tabs.some((tab) => tab.id === topicTarget.id));
  assert.deepEqual(state.topics.map((topic) => topic.title).sort(), ["Fixture /one", "Fixture /three"]);
  await dashboard.locator("#save-topics").click();
  await waitState((state) => state.topics.length === 2 && state.operation?.status === "done");
  const storedTopics = await dashboard.evaluate(async () => {
    const { Library } = await import("./lib/library.js");
    const db = await new Library().open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("topics", "readonly");
      const request = transaction.objectStore("topics").getAll();
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  });
  for (const topic of storedTopics) {
    assert.deepEqual(Object.keys(topic).sort(), ["createdAt", "id", "title", "updatedAt"]);
  }
  passed("Save topics stores only page titles/dates/IDs, deduplicates and leaves links and browser tabs untouched");
  await dashboard.locator("#clear").click();
  await dashboard.locator("#view-topics").click();
  assert.equal(await dashboard.locator(".topic-row").count(), 2);
  assert.equal(await dashboard.locator("#topic-list img, #topic-list a").count(), 0);
  for (const id of ["grid", "enable", "capture-missing", "window-filter", "category-filter"]) {
    assert.equal(await dashboard.locator(`#${id}`).isVisible(), false);
  }
  const originalTopic = state.topics.find((topic) => topic.title === "Fixture /one");
  await dashboard.locator(`.topic-row[data-id="${originalTopic.id}"]`).getByRole("button", { name: /^Edit topic/ }).click();
  await dashboard.locator("#topic-name").fill("   ");
  await dashboard.locator("#confirm").click();
  assert(await dashboard.locator("#dialog").isVisible());
  assert.equal(await dashboard.locator("#topic-name").evaluate((input) => input.validity.valid), false);
  await dashboard.locator("#topic-name").fill("Learning agents");
  await dashboard.locator("#topic-name").press("Enter");
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => state.topics.some((topic) => topic.id === originalTopic.id && topic.title === "Learning agents"));
  assert.equal(state.topics.find((topic) => topic.id === originalTopic.id).createdAt, originalTopic.createdAt);
  await dashboard.locator("#add-topic").click();
  await dashboard.locator("#topic-name").fill("Temporary topic");
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  await waitState((state) => state.topics.length === 3);
  await dashboard.locator("#sort").selectOption("title");
  assert.deepEqual(await dashboard.locator(".topic-title").allTextContents(),
    ["Fixture /three", "Learning agents", "Temporary topic"]);
  await dashboard.locator("#search").fill("learning");
  await dashboard.locator("#select-all").check();
  assert.equal(await dashboard.locator(".topic-row.selected").count(), 1);
  await dashboard.locator("#search").fill("temporary");
  assert.equal(await dashboard.locator(".topic-row.selected").count(), 0);
  await dashboard.locator("#select-all").check();
  await dashboard.locator("#delete-topics").click();
  await dashboard.keyboard.press("Escape");
  assert.equal((await call("state")).topics.length, 3);
  await dashboard.locator("#delete-topics").click();
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => state.topics.length === 2 && state.operation?.status === "done");
  assert.equal(state.saved.length, 0);
  assert(state.tabs.some((tab) => tab.id === target.id));
  await dashboard.locator("#search").fill("");
  await dashboard.reload();
  await dashboard.locator(".card").first().waitFor();
  await dashboard.locator("#view-topics").click();
  assert.equal(await dashboard.locator(".topic-row").count(), 2);
  assert.equal(await dashboard.locator("#sort").inputValue(), "title");
  await dashboard.setViewportSize({ width: 720, height: 900 });
  assert(await dashboard.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await dashboard.screenshot({ path: path.join(resultsDir, "revisit-topics.png"), fullPage: true });
  await dashboard.setViewportSize({ width: 1440, height: 1000 });
  await dashboard.locator("#view-open").click();
  passed("Text-only topic list supports editing, blank-name validation, manual add, sort, filtered deletion and reload");
  const topicRollback = await dashboard.evaluate(async () => {
    const { Library } = await import("./lib/library.js");
    const library = new Library({ databaseName: "etm-topic-rollback-test" });
    const topic = await library.saveTopic("Keep topic");
    await library.save({ url: "https://topic-rollback.test/", title: "Keep link" });
    const before = await library.snapshot();
    const backup = JSON.parse(await library.exportBackup());
    backup.records[0].title = "Must not change";
    backup.records[0].lastSavedAt = "2099-01-01T00:00:00.000Z";
    backup.topics.push({ ...topic, id: "incoming", title: "New topic" });
    const originalPut = IDBObjectStore.prototype.put;
    const originalDelete = IDBObjectStore.prototype.delete;
    const failures = [];
    IDBObjectStore.prototype.put = function (...args) {
      const result = originalPut.apply(this, args);
      if (this.name === "topics") throw new DOMException("Injected topic quota failure", "QuotaExceededError");
      return result;
    };
    for (const action of [() => library.editTopic(topic.id, "Failed edit"),
      () => library.importBackup(JSON.stringify(backup))]) {
      try { await action(); }
      catch (error) { failures.push(error.message); }
    }
    IDBObjectStore.prototype.put = originalPut;
    IDBObjectStore.prototype.delete = function (...args) {
      const result = originalDelete.apply(this, args);
      if (this.name === "topics") throw new DOMException("Injected topic deletion failure", "QuotaExceededError");
      return result;
    };
    try { await library.deleteTopics([topic.id]); }
    catch (error) { failures.push(error.message); }
    finally {
      IDBObjectStore.prototype.put = originalPut;
      IDBObjectStore.prototype.delete = originalDelete;
    }
    return { failures, before, after: await library.snapshot() };
  });
  assert.equal(topicRollback.failures.length, 3);
  assert.deepEqual(topicRollback.after, topicRollback.before);
  passed("Actual IndexedDB topic edit/delete and cross-library import roll back on injected storage failure");
  const capture = await call("capture", { targets: [target] });
  assert(capture[0].ok, JSON.stringify(capture));
  state = await call("state");
  const previewMeta = state.tabs.find((tab) => tab.id === target.id).screenshot;
  assert(previewMeta?.previewKey);
  const captureImage = await dashboard.evaluate(async (key) => {
    const { PreviewStore } = await import("./lib/previews.js");
    return (await new PreviewStore().get(key)).screenshot;
  }, previewMeta.previewKey);
  assert(captureImage.dataUrl.startsWith("data:image/jpeg;base64,"));
  const activeAfter = await dashboard.evaluate(() => chrome.tabs.query({ active: true, currentWindow: true }));
  assert(activeAfter[0].url.includes("dashboard.html"));
  passed("Genuine visible-tab screenshot and original focus restoration");
  const originalPreview = state.tabs.find((tab) => tab.id === target.id).screenshot;
  await worker.evaluate(() => {
    globalThis.originalCaptureForTest = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = async () => { throw new Error("Injected refresh failure"); };
  });
  try {
    const failedRefresh = await call("capture", { targets: [target] });
    assert.equal(failedRefresh[0].ok, false);
    assert.match(failedRefresh[0].error, /Injected refresh failure/);
    const afterFailure = (await call("state")).tabs.find((tab) => tab.id === target.id);
    assert.deepEqual(afterFailure.screenshot, originalPreview);
    assert.equal(afterFailure.captureStatus, "Capture Failed");
    await dashboard.reload();
    await dashboard.locator(".card").first().waitFor();
    assert.deepEqual((await call("state")).tabs.find((tab) => tab.id === target.id).screenshot, originalPreview);
  } finally {
    await worker.evaluate(() => {
      chrome.tabs.captureVisibleTab = globalThis.originalCaptureForTest;
      delete globalThis.originalCaptureForTest;
    });
  }
  passed("Failed screenshot refresh and dashboard reload retain the last successful preview");
  const capacity = await dashboard.evaluate(async (screenshot) => {
    const { PreviewStore, previewKey } = await import(chrome.runtime.getURL("lib/previews.js"));
    const one = { id: 100, url: screenshot.url };
    const two = { id: 101, url: `${screenshot.url}?cache-test=2` };
    const entry = { key: previewKey(one), url: one.url, screenshot };
    const maxBytes = new TextEncoder().encode(JSON.stringify(entry)).byteLength + 16;
    const store = new PreviewStore({ databaseName: "etm-preview-capacity-test", maxBytes });
    await store.put(one, screenshot, [one]);
    let error = "";
    try { await store.put(two, { ...screenshot, url: two.url }, [one, two]); }
    catch (cause) { error = cause.message; }
    const retained = await store.forTabs([one, two]);
    return { error, first: retained.get(one.id), second: retained.get(two.id) };
  }, captureImage);
  assert.match(capacity.error, /Existing screenshots were kept/);
  assert.deepEqual(capacity.first.screenshot, captureImage);
  assert.equal(capacity.second, null);
  passed("Actual preview capacity failure preserves existing images instead of evicting open tabs");
  await dashboard.locator(`.card[data-id="${target.id}"]`).getByRole("button", { name: /^Rename/ }).click();
  await dashboard.locator("#link-name").fill("Reading queue");
  await dashboard.locator("#link-name").press("Enter");
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  await waitState((state) => state.tabs.find((tab) => tab.id === target.id)?.title === "Reading queue");
  assert.equal((await call("state")).saved.length, 0);
  passed("Open-tab rename persists without implicitly saving; Enter confirms the name dialog");
  assert((await call("save", { targets: [target] }))[0].ok);
  assert((await call("save", { targets: [target] }))[0].ok);
  state = await call("state");
  assert.equal(state.saved.length, 1);
  assert(state.saved[0].screenshot);
  assert.equal(state.saved[0].title, "Reading queue");
  passed("Durable screenshot save and exact-URL deduplication");
  await dashboard.locator("#view-saved").click();
  await dashboard.locator(".card").getByRole("button", { name: /^Rename/ }).click();
  await dashboard.locator("#link-name").fill("My reference");
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => state.saved[0]?.title === "My reference");
  assert.equal(state.tabs.find((tab) => tab.id === target.id).title, "My reference",
    JSON.stringify({ tabs: state.tabs.map(({ id, title, url }) => ({ id, title, url })),
      saved: state.saved.map(({ title, customTitle, url }) => ({ title, customTitle, url })), operation: state.operation }));
  assert(state.saved[0].screenshot);
  await dashboard.locator("#view-open").click();
  passed("Saved-link rename updates both views and keeps the screenshot");
  await dashboard.locator(`.card[data-id="${target.id}"] input[type="checkbox"]`).check();
  assert.deepEqual(await dashboard.locator("#save-category option").allTextContents(),
    ["Work", "Personal", "Uncategorised", "Add category"]);
  await dashboard.locator("#save-category").selectOption("personal");
  await dashboard.locator("#save").click();
  await waitState((state) => state.saved[0]?.categoryId === "personal" && state.operation?.status === "done");
  await dashboard.locator("#save-category").selectOption("__add");
  await dashboard.locator("#category-name").fill("Research");
  await dashboard.locator("#category-name").press("Enter");
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => state.categories.some((item) => item.name === "Research"));
  const researchId = state.categories.find((item) => item.name === "Research").id;
  await dashboard.waitForFunction((id) => document.getElementById("save-category").value === id, researchId);
  await dashboard.locator("#save").click();
  await waitState((state) => state.saved[0]?.categoryId === researchId && state.operation?.status === "done");
  await dashboard.locator("#save-category").selectOption("__add");
  await dashboard.locator("#category-name").fill(" research ");
  await dashboard.locator("#confirm").click();
  assert(await dashboard.locator("#dialog").isVisible());
  assert.equal(await dashboard.locator("#category-name").evaluate((input) => input.validity.valid), false);
  await dashboard.keyboard.press("Escape");
  assert.equal((await call("state")).categories.length, 4);
  await dashboard.locator("#manage-categories").click();
  await dashboard.locator("#managed-category").selectOption(researchId);
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#category-name").fill("References");
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  await waitState((state) => state.categories.some((item) => item.id === researchId && item.name === "References"));
  await dashboard.reload();
  await dashboard.locator(".card").first().waitFor();
  await dashboard.locator(`.card[data-id="${target.id}"] input[type="checkbox"]`).check();
  assert.equal(await dashboard.locator("#save-category").inputValue(), researchId);
  await dashboard.locator("#view-saved").click();
  await dashboard.locator("#category-filter").selectOption("personal");
  assert.equal(await dashboard.locator(".card").count(), 0);
  await dashboard.locator("#category-filter").selectOption(researchId);
  assert.equal(await dashboard.locator(".card").count(), 1);
  assert.equal(await dashboard.locator(".category-note").textContent(), "References");
  assert.deepEqual(await dashboard.locator(".category-heading h2").allTextContents(), ["References"]);
  assert.equal(await dashboard.locator(".category-count").textContent(), "1 saved link");
  passed("Actual category dropdown, duplicate rejection, rename, filtering and selection preference reload");
  await dashboard.locator("#manage-categories").click();
  await dashboard.locator("#managed-category").selectOption(researchId);
  await dashboard.locator("#category-action").selectOption("delete");
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog-title").filter({ hasText: 'Delete "References"?' }).waitFor();
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => !state.categories.some((item) => item.id === researchId));
  assert.equal(state.saved[0].categoryId, "uncategorised");
  assert.equal(state.saved[0].title, "My reference");
  assert(state.saved[0].screenshot);
  assert(state.tabs.some((tab) => tab.id === target.id));
  await dashboard.locator(".category-heading h2").filter({ hasText: /^Uncategorised$/ }).waitFor();
  assert.equal(await dashboard.locator(".saved-category").count(), 1);
  passed("Deleting a custom category keeps links, images and live tabs and moves links to Uncategorised");
  const durableCategoryResult = await call("add-category", { name: "Restart category" });
  const durableCategoryId = durableCategoryResult[0].id;
  const categoryRollback = await dashboard.evaluate(async () => {
    const { Library } = await import("./lib/library.js");
    const library = new Library({ databaseName: "etm-category-rollback-test" });
    const category = await library.addCategory("Protected category");
    await library.save({ url: "https://category.test/", title: "Kept", categoryId: category.id });
    const before = await library.snapshot();
    const original = IDBObjectStore.prototype.put;
    let failure = "";
    IDBObjectStore.prototype.put = function (...args) {
      original.apply(this, args);
      throw new DOMException("Injected category quota failure", "QuotaExceededError");
    };
    try { await library.deleteCategory(category.id); }
    catch (error) { failure = error.message; }
    finally { IDBObjectStore.prototype.put = original; }
    return { failure, before, after: await library.snapshot() };
  });
  assert.match(categoryRollback.failure, /quota failure/);
  assert.deepEqual(categoryRollback.after, categoryRollback.before);
  passed("Actual IndexedDB category deletion rolls back both reassignment and category removal on failure");
  await dashboard.locator("#category-filter").selectOption("");
  await dashboard.locator("#view-open").click();
  const second = state.tabs.find((tab) => tab.url === `${base}/two`);
  await dashboard.evaluate((id) => chrome.tabs.update(id, { pinned: true }), second.id);
  assert.equal((await call("close", { targets: [second] }))[0].ok, false);
  await dashboard.evaluate((id) => chrome.tabs.update(id, { pinned: false }), second.id);
  assert((await call("save-close", { targets: [second], options: { categoryId: "personal" } }))[0].ok);
  state = await call("state");
  assert(!state.tabs.some((tab) => tab.id === second.id));
  assert.equal(state.saved.length, 2);
  assert.equal(state.saved.find((record) => record.url === second.url).categoryId, "personal");
  passed("Pinned protection and save-before-close");
  await call("save", { targets: [target], options: { categoryId: "work" } });
  await call("save", { targets: [topicTarget], options: { categoryId: durableCategoryId } });
  state = await call("state");
  const temporarySaved = state.saved.find((record) => record.url === topicTarget.url);
  await dashboard.locator("#view-saved").click();
  await dashboard.waitForFunction(() => document.querySelectorAll(".saved-category").length === 3);
  assert.deepEqual(await dashboard.locator(".category-heading h2").allTextContents(), ["Work", "Personal", "Restart category"]);
  assert.deepEqual(await dashboard.locator(".category-count").allTextContents(), ["1 saved link", "1 saved link", "1 saved link"]);
  for (const record of state.saved) {
    assert.equal(await dashboard.locator(`.saved-category[data-category-id="${record.categoryId}"] .card[data-id="${record.id}"]`).count(), 1);
  }
  await dashboard.locator("#select-all").check();
  assert.equal(await dashboard.locator(".card.selected").count(), 3);
  await dashboard.locator("#category-filter").selectOption("work");
  assert.deepEqual(await dashboard.locator(".category-heading h2").allTextContents(), ["Work"]);
  assert.equal(await dashboard.locator(".card.selected").count(), 1);
  await dashboard.locator("#category-filter").selectOption("");
  await dashboard.locator("#search").fill("My reference");
  assert.deepEqual(await dashboard.locator(".category-heading h2").allTextContents(), ["Work"]);
  await dashboard.locator("#search").fill("");
  await dashboard.locator("#clear").click();
  await dashboard.screenshot({ path: path.join(resultsDir, "saved-category-groups.png"), fullPage: true });
  passed("Saved links are segregated into named category sections with filtered counts and hidden empty categories");
  const displayedIds = await dashboard.locator(".saved-category .card").evaluateAll((cards) => cards.map((card) => card.dataset.id));
  const expectedUrls = displayedIds.map((id) => state.saved.find((record) => record.id === id).url);
  const beforeGroupedOpen = await dashboard.evaluate((windowId) => chrome.tabs.query({ windowId }), win3.id);
  await dashboard.locator("#select-all").check();
  await dashboard.locator("#open").click();
  await dashboard.locator("#destination").selectOption(String(win3.id));
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  await waitState((state) => state.operation?.command === "open" && state.operation.status === "done" &&
    state.operation.results.length === 3);
  const afterGroupedOpen = await dashboard.evaluate((windowId) => chrome.tabs.query({ windowId }), win3.id);
  const previousIds = new Set(beforeGroupedOpen.map((tab) => tab.id));
  assert.deepEqual(afterGroupedOpen.filter((tab) => !previousIds.has(tab.id)).sort((a, b) => a.index - b.index)
    .map((tab) => tab.url), expectedUrls);
  await dashboard.locator("#clear").click();
  await dashboard.locator(`.card[data-id="${temporarySaved.id}"] input[type="checkbox"]`).check();
  await dashboard.locator("#delete").click();
  await dashboard.locator("#confirm").click();
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  state = await waitState((state) => state.saved.length === 2 && state.operation?.status === "done");
  await dashboard.waitForFunction(() => document.querySelectorAll(".saved-category").length === 2);
  assert.deepEqual(await dashboard.locator(".category-heading h2").allTextContents(), ["Work", "Personal"]);
  assert(state.tabs.some((tab) => tab.id === topicTarget.id));
  passed("Grouped bulk opening follows visual category/card order and grouped deletion affects only selected saved links");
  const ids = state.saved.map((record) => record.id);
  const beforeWindows = state.windows.length;
  assert((await call("open", { ids, destination: "new" })).every((result) => result.ok));
  state = await call("state");
  assert.equal(state.windows.length, beforeWindows + 1);
  assert.equal(state.saved.length, 2);
  assert((await call("open", { ids, destination: win3.id })).every((result) => result.ok));
  passed("Existing-window opening and exactly one new window; saved entries retained");
  const backup = await call("export");
  const topicIds = state.topics.map((topic) => topic.id);
  await call("delete-topics", { ids: topicIds });
  assert.equal((await call("state")).topics.length, 0);
  await call("delete", { ids });
  assert.equal((await call("state")).saved.length, 0);
  const preview = await call("preview-import", { text: typeof backup === "string" ? backup : JSON.stringify(backup) });
  assert.equal(preview.newCount, 2);
  assert.equal(preview.newTopicCount, 2);
  await call("import", { text: typeof backup === "string" ? backup : JSON.stringify(backup) });
  state = await call("state");
  assert.equal(state.saved.length, 2);
  assert(state.saved.find((record) => record.url === target.url).screenshot);
  assert.equal(state.saved.find((record) => record.url === target.url).title, "My reference");
  assert.equal(state.saved.find((record) => record.url === second.url).categoryId, "personal");
  assert(state.categories.some((category) => category.name === "Restart category"));
  assert(state.topics.some((topic) => topic.title === "Learning agents"));
  assert.equal(state.topics.length, 2);
  let rejected = false;
  try { await call("import", { text: '{"version":999}' }); }
  catch { rejected = true; }
  assert(rejected);
  assert.equal((await call("state")).saved.length, 2);
  passed("Atomic backup round trip and invalid-import rejection");
  passed("Topic backup restores text-only entries alongside saved links without retaining source URLs or images");
  const rollback = await dashboard.evaluate(async () => {
    const { Library } = await import("./lib/library.js");
    const store = new Library({ databaseName: "etm-transaction-test" });
    await store.save({ url: "https://before.test/", title: "Before" });
    const before = await store.exportBackup();
    const incoming = JSON.parse(before);
    incoming.records.push({ ...incoming.records[0], id: "new", url: "https://after.test/", title: "After", screenshot: null });
    const original = IDBObjectStore.prototype.put;
    let failure = "";
    IDBObjectStore.prototype.put = function (...args) {
      original.apply(this, args);
      throw new DOMException("Injected quota failure", "QuotaExceededError");
    };
    try { await store.importBackup(JSON.stringify(incoming)); }
    catch (error) { failure = error.message; }
    finally { IDBObjectStore.prototype.put = original; }
    const after = await store.list();
    return { failure, after };
  });
  assert(rollback.failure);
  assert.equal(rollback.after.length, 1);
  assert.equal(rollback.after[0].url, "https://before.test/");
  passed("Actual IndexedDB import transaction rolls back after injected quota failure");
  const badImage = JSON.parse(typeof backup === "string" ? backup : JSON.stringify(backup));
  const imageRecord = badImage.records.find((record) => record.screenshot);
  imageRecord.screenshot.width += 1;
  let wrongDimensionsRejected = false;
  try { await call("preview-import", { text: JSON.stringify(badImage) }); }
  catch { wrongDimensionsRejected = true; }
  assert(wrongDimensionsRejected, "Imported image dimensions must match the decoded image.");
  imageRecord.screenshot.dataUrl = "data:image/jpeg;base64," +
    Buffer.from([255, 216, 255, 224, 0, 2, ...Array(24).fill(0), 255, 217]).toString("base64");
  let corruptImageRejected = false;
  try { await call("import", { text: JSON.stringify(badImage) }); }
  catch { corruptImageRejected = true; }
  assert(corruptImageRejected, "Corrupt image with a valid JPEG signature must not import.");
  assert.equal((await call("state")).saved.length, 2);
  passed("Decoded screenshot dimension validation and corrupt-image rejection before mutation");
  await dashboard.reload();
  await dashboard.locator(".card").first().waitFor();
  await dashboard.locator("#view-saved").click();
  await dashboard.locator("#search").fill("one");
  await dashboard.locator("#select-all").check();
  assert.equal(await dashboard.locator(".card.selected").count(), 1);
  await dashboard.locator("#open").click();
  await dashboard.locator("#dialog").waitFor();
  assert(await dashboard.locator("#destination").isVisible());
  await dashboard.locator('button[value="cancel"]').click();
  passed("Dashboard filtering, select-all scope, and mandatory destination dialog");
  const currentBackup = await call("export");
  const stress = JSON.parse(currentBackup);
  const sample = stress.records[0];
  stress.records = Array.from({ length: 500 }, (_, index) => ({
    ...sample, id: `stress-${index}`, title: `Stress fixture ${index}`,
    url: `${base}/stress/${index}`, screenshot: null, customTitle: undefined,
    categoryId: ["work", "personal", "uncategorised", durableCategoryId][index % 4]
  }));
  await call("import", { text: JSON.stringify(stress) });
  await dashboard.locator("#search").fill("stress fixture");
  await dashboard.waitForTimeout(500);
  assert.equal(await dashboard.locator(".card").count(), 500);
  assert.equal(await dashboard.locator(".saved-category").count(), 4);
  assert.deepEqual(await dashboard.locator(".category-count").allTextContents(), Array(4).fill("125 saved links"));
  await dashboard.locator("#select-all").check();
  assert.equal(await dashboard.locator(".card.selected").count(), 500);
  await dashboard.locator("#search").fill("stress fixture 499");
  assert.equal(await dashboard.locator(".card.selected").count(), 1);
  assert.equal(await dashboard.locator(".saved-category").count(), 1);
  assert.equal(await dashboard.locator(".category-count").textContent(), "1 saved link");
  const stressIds = (await call("state")).saved.filter((item) => item.url.startsWith(`${base}/stress/`)).map((item) => item.id);
  await call("delete", { ids: stressIds });
  await dashboard.locator("#search").fill("");
  if (await dashboard.locator("#clear").isVisible()) await dashboard.locator("#clear").click();
  passed("500-card grouped dashboard selection, per-category counts and filter pruning");
  // Exercise keyboard access using the browser's native dialog focus handling.
  await dashboard.locator("#select-all").focus();
  await dashboard.keyboard.press("Space");
  await dashboard.locator("#open").click();
  await dashboard.locator("#dialog").waitFor({ state: "visible" });
  assert(await dashboard.locator("#dialog").isVisible());
  await dashboard.keyboard.press("Escape");
  await dashboard.locator("#dialog").waitFor({ state: "hidden" });
  assert(!await dashboard.locator("#dialog").isVisible());
  passed("Keyboard selection and Escape dialog dismissal");
  // End on a successful operation for clean workspace screenshots.
  await call("save", { targets: [target], options: { categoryId: durableCategoryId } });
  await dashboard.locator("#search").fill("");
  await dashboard.screenshot({ path: path.join(resultsDir, "saved-links.png"), fullPage: true });
  await dashboard.setViewportSize({ width: 720, height: 900 });
  assert(await dashboard.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await dashboard.screenshot({ path: path.join(resultsDir, "compact-layout.png"), fullPage: true });
  await dashboard.setViewportSize({ width: 1440, height: 1000 });
  passed("Compact 720px dashboard layout without horizontal overflow");
  await dashboard.locator("#view-open").click();
  await dashboard.screenshot({ path: path.join(resultsDir, "open-tabs.png"), fullPage: true });
  assert.deepEqual(errors, []);
  passed("Dashboard rendering without page errors; screenshots recorded");
  await context.close();
  context = null;
  context = await chromium.launchPersistentContext(path.join(runDir, "profile"), {
    channel: "msedge", headless: false,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run"]
  });
  const restartedWorker = context.serviceWorkers().find((item) => item.url().endsWith("/background.js")) ||
    await context.waitForEvent("serviceworker", { predicate: (item) => item.url().endsWith("/background.js"), timeout: 30_000 });
  assert.equal(new URL(restartedWorker.url()).host, extensionId);
  const restarted = await context.newPage();
  await restarted.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const durable = await restarted.evaluate(async () => {
    const result = await chrome.runtime.sendMessage({ command: "state" });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  });
  assert.equal(durable.saved.length, 2);
  assert(durable.saved.find((record) => record.url === target.url).screenshot);
  assert.equal(durable.saved.find((record) => record.url === target.url).title, "My reference");
  assert.equal(durable.saved.find((record) => record.url === target.url).categoryId, durableCategoryId);
  assert(durable.categories.some((category) => category.id === durableCategoryId && category.name === "Restart category"));
  assert.equal(durable.topics.length, 2);
  assert(durable.topics.some((topic) => topic.title === "Learning agents"));
  passed("Library and screenshots persist after actual Edge restart");
  await restarted.locator("#view-topics").click();
  await restarted.locator(".topic-row").first().waitFor();
  assert.equal(await restarted.locator(".topic-row").count(), 2);
  passed("Revisit Topics remains editable and visible after actual Edge restart");
  const reopenedId = await restarted.evaluate(async (url) =>
    (await chrome.tabs.create({ url, active: false })).id, target.url);
  await restarted.waitForFunction(async ({ id, url }) => {
    const tab = await chrome.tabs.get(id);
    return tab.url === url && tab.status === "complete";
  }, { id: reopenedId, url: target.url });
  const liveAfterRestart = await restarted.evaluate(async (id) => {
    const result = await chrome.runtime.sendMessage({ command: "state" });
    if (!result.ok) throw new Error(result.error);
    return result.value.tabs.find((tab) => tab.id === id);
  }, reopenedId);
  assert(liveAfterRestart.screenshot);
  assert.equal(liveAfterRestart.screenshot.url, target.url);
  assert.equal(liveAfterRestart.title, "My reference");
  passed("Live screenshot cache and custom URL name survive actual Edge restart and new tab IDs");
  const migrated = await restarted.evaluate(async () => {
    const name = "etm-v1-migration-test";
    const oldRecord = {
      id: "legacy", url: "https://legacy.test/", title: "Legacy title",
      firstSavedAt: "2026-01-01T00:00:00.000Z", lastSavedAt: "2026-01-01T00:00:00.000Z", screenshot: null
    };
    await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("records", { keyPath: "id" });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction("records", "readwrite");
        transaction.objectStore("records").put(oldRecord);
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => reject(transaction.error);
      };
    });
    const { Library } = await import("./lib/library.js");
    const library = new Library({ databaseName: name });
    const before = await library.list();
    await library.rename(oldRecord.url, "Migrated name");
    return { before, after: await library.list(), names: await library.names(), topics: (await library.snapshot()).topics };
  });
  assert.equal(migrated.before[0].title, "Legacy title");
  assert.equal(migrated.before[0].categoryId, "uncategorised");
  assert.equal(migrated.after[0].id, "legacy");
  assert.equal(migrated.after[0].title, "Migrated name");
  assert.equal(migrated.names["https://legacy.test/"], "Migrated name");
  assert.deepEqual(migrated.topics, []);
  passed("Version-one saved library upgrades without losing existing records");
  const migratedV12 = await restarted.evaluate(async ({ record, category }) => {
    const name = "etm-v12-topics-migration-test";
    const alias = { url: record.url, title: record.customTitle, updatedAt: record.lastSavedAt };
    await new Promise((resolve, reject) => {
      const request = indexedDB.open(name, 3);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("records", { keyPath: "id" });
        request.result.createObjectStore("names", { keyPath: "url" });
        request.result.createObjectStore("categories", { keyPath: "id" });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction(["records", "names", "categories"], "readwrite");
        transaction.objectStore("records").put(record);
        transaction.objectStore("names").put(alias);
        transaction.objectStore("categories").put(category);
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onabort = () => reject(transaction.error);
      };
    });
    const { Library } = await import("./lib/library.js");
    const library = new Library({ databaseName: name });
    const before = await library.snapshot();
    await library.saveTopic("A migrated topic");
    return { before, after: await library.snapshot() };
  }, { record: durable.saved.find((record) => record.url === target.url),
    category: durable.categories.find((category) => category.id === durableCategoryId) });
  assert.deepEqual(migratedV12.before.topics, []);
  assert.equal(migratedV12.after.topics[0].title, "A migrated topic");
  assert.deepEqual(migratedV12.after.saved, migratedV12.before.saved);
  assert.deepEqual(migratedV12.after.names, migratedV12.before.names);
  assert.deepEqual(migratedV12.after.categories, migratedV12.before.categories);
  passed("Version 1.2 database upgrades with saved links, names, categories and screenshots unchanged");
  await context.close();
  context = null;
  delete manifest.host_permissions;
  await writeFile(path.join(extension, "manifest.json"), JSON.stringify(manifest));
  context = await chromium.launchPersistentContext(path.join(runDir, "no-permission-profile"), {
    channel: "msedge", headless: false,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-first-run"]
  });
  const freshWorker = context.serviceWorkers().find((item) => item.url().endsWith("/background.js")) ||
    await context.waitForEvent("serviceworker", { predicate: (item) => item.url().endsWith("/background.js") });
  const freshId = new URL(freshWorker.url()).host;
  const noPermissionFixture = await context.newPage();
  await noPermissionFixture.goto(`${base}/no-permission`);
  const freshDashboard = await context.newPage();
  await freshDashboard.goto(`chrome-extension://${freshId}/dashboard.html`);
  const deniedResult = await freshDashboard.evaluate(async (url) => {
    const send = async (command, payload = {}) => {
      const result = await chrome.runtime.sendMessage({ command, ...payload });
      if (!result.ok) throw new Error(result.error);
      return result.value;
    };
    const inventory = await send("state");
    const target = inventory.tabs.find((tab) => tab.url === url);
    const captures = await send("capture", { targets: [target] });
    const topicSaves = await send("save-topics", { targets: [target] });
    const saves = await send("save", { targets: [target] });
    const state = await send("state");
    return { permission: state.permission, captures, saves, saved: state.saved, topicSaves, topics: state.topics };
  }, `${base}/no-permission`);
  assert.equal(deniedResult.permission, false);
  assert.equal(deniedResult.captures[0].ok, false);
  assert.match(deniedResult.captures[0].error, /access/i);
  assert.equal(deniedResult.saves[0].ok, true);
  assert.equal(deniedResult.saved[0].screenshot, null);
  assert.equal(deniedResult.topicSaves[0].ok, true);
  assert.equal(deniedResult.topics[0].title, "Fixture /no-permission");
  passed("Shipped optional-permission manifest: denied capture still allows saving");
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  if (context) await context.close();
  await new Promise((resolve) => server.close(resolve));
  await writeFile(path.join(resultsDir, "edge-report.json"), JSON.stringify(report, null, 2));
  // Only this specifically created isolated test directory is removed.
  await rm(runDir, { recursive: true, force: true });
}

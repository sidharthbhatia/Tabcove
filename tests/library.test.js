import test from "node:test";
import assert from "node:assert/strict";
import { Library, LIMITS, assertBackupBudget, mergeRecords, mergeTopics, validateBackup } from "../lib/library.js";

const EARLY = "2025-01-01T00:00:00.000Z";
const MIDDLE = "2025-02-01T00:00:00.000Z";
const LATE = "2025-03-01T00:00:00.000Z";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ZkAAAAASUVORK5CYII=";
const capture = (url = "https://example.com/", capturedAt = MIDDLE) =>
  ({ dataUrl: PNG, capturedAt, url, width: 1, height: 1 });
const record = (overrides = {}) => ({
  id: "existing-id", url: "https://example.com/", title: "Original",
  categoryId: "uncategorised",
  firstSavedAt: EARLY, lastSavedAt: MIDDLE, screenshot: null, ...overrides,
});
const backup = (records = [record()], overrides = {}) =>
  ({ format: "edge-tab-manager", version: 1, exportedAt: LATE, records, ...overrides }); // old format, must still import

// A transactional, queued test double: writes become visible only on completion.
// It deliberately fails after a staged put to exercise rollback, not just validation.
function memoryIndexedDB() {
  const databases = new Map();
  const state = { failNextWrite: false };
  return {
    state,
    open(name) {
      const request = {};
      queueMicrotask(() => {
        let database = databases.get(name);
        const created = !database;
        if (created) {
          let data = new Map();
          const keyPaths = new Map();
          const queue = [];
          let running = false;
          const pump = () => {
            if (running || !queue.length) return;
            running = true;
            queue.shift()();
          };
          database = {
            close() {},
            objectStoreNames: { contains: (name) => data.has(name) },
            createObjectStore(name, { keyPath }) {
              data.set(name, new Map());
              keyPaths.set(name, keyPath);
            },
            transaction(_storeName, mode) {
              const transaction = {};
              let staged;
              let aborted = false;
              const requests = [];
              const finish = () => {
                if (aborted) transaction.onabort?.();
                else {
                  if (mode === "readwrite") data = staged;
                  transaction.oncomplete?.();
                }
                running = false;
                pump();
              };
              const storeFor = (name) => ({
                getAll() {
                  const read = {};
                  requests.push(() => {
                    read.result = structuredClone([...staged.get(name).values()]);
                    read.onsuccess?.();
                  });
                  return read;
                },
                put(value) {
                  staged.get(name).set(value[keyPaths.get(name)], structuredClone(value));
                  if (state.failNextWrite) {
                    state.failNextWrite = false;
                    transaction.error = new Error("Injected quota failure");
                    aborted = true;
                  }
                },
                delete(id) { staged.get(name).delete(id); },
              });
              transaction.objectStore = storeFor;
              transaction.abort = () => { aborted = true; };
              queue.push(() => {
                staged = new Map([...data].map(([name, values]) => [name, new Map(values)]));
                queueMicrotask(() => {
                  for (const run of requests) run();
                  queueMicrotask(finish);
                });
              });
              queueMicrotask(pump);
              return transaction;
            },
          };
          databases.set(name, database);
        }
        request.result = database;
        if (created) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

const makeLibrary = () => {
  const indexedDB = memoryIndexedDB();
  return { library: new Library({ databaseName: "test-library", indexedDB }), indexedDB };
};

test("revisit topics store only names and dates, deduplicate and remain editable after reload", async () => {
  const { library, indexedDB } = makeLibrary();
  const first = await library.saveTopic("  Machine learning  ");
  const repeat = await library.saveTopic("MACHINE LEARNING");
  assert.equal(repeat.id, first.id);
  assert.deepEqual(Object.keys(first).sort(), ["createdAt", "id", "title", "updatedAt"]);
  assert.equal((await library.list()).length, 0);
  assert.deepEqual(await library.names(), {});
  const edited = await library.editTopic(first.id, "Agent workflows");
  assert.equal(edited.id, first.id);
  assert.equal(edited.createdAt, first.createdAt);
  const reopened = new Library({ databaseName: "test-library", indexedDB });
  assert.deepEqual((await reopened.snapshot()).topics, [edited]);
  await library.saveTopic("Another topic");
  assert.equal(await library.deleteTopics([first.id]), 1);
  assert.equal((await library.snapshot()).topics[0].title, "Another topic");
});

test("invalid, duplicate and quota-failing topic edits leave the whole library unchanged", async () => {
  const { library, indexedDB } = makeLibrary();
  const first = await library.saveTopic("First topic");
  await library.saveTopic("Second topic");
  await library.save({ url: "https://example.com/", title: "Keep", screenshot: capture() });
  const before = await library.snapshot();
  for (const title of ["", "   ", "bad\nname", "a".repeat(LIMITS.maxTitleLength + 1)]) {
    await assert.rejects(library.saveTopic(title), /Topic name/);
    await assert.rejects(library.editTopic(first.id, title), /Topic name/);
  }
  await assert.rejects(library.editTopic(first.id, " second topic "), /unique/);
  await assert.rejects(library.editTopic("missing", "Updated"), /no longer exists/);
  await assert.rejects(library.deleteTopics([first.id, "missing"]), /no longer exists/);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.editTopic(first.id, "Not committed"), /quota/);
  assert.deepEqual(await library.snapshot(), before);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.saveTopic("Not saved"), /quota/);
  assert.deepEqual(await library.snapshot(), before);
});

test("concurrent topic saves deduplicate names without losing independent topics", async () => {
  const { library, indexedDB } = makeLibrary();
  const other = new Library({ databaseName: "test-library", indexedDB });
  const [first, repeated] = await Promise.all([
    library.saveTopic("Explore agents"), other.saveTopic(" explore AGENTS "),
    other.saveTopic("A different topic")
  ]);
  assert.equal(first.id, repeated.id);
  assert.equal((await library.snapshot()).topics.length, 2);
});

test("topic backups round-trip without links and older formats preserve existing topics", async () => {
  const { library } = makeLibrary();
  const topic = await library.saveTopic('Explore "agents" \u6f22');
  const exported = await library.exportBackup();
  const parsed = JSON.parse(exported);
  assert.equal(parsed.version, 3);
  assert.equal(parsed.records.length, 0);
  assert.equal(assertBackupBudget([], LIMITS.maxBackupBytes, parsed.categories, parsed.topics), Buffer.byteLength(exported));
  const { library: restored } = makeLibrary();
  const preview = await restored.previewImport(exported);
  assert.equal(preview.topicCount, 1);
  assert.equal(preview.newTopicCount, 1);
  await restored.importBackup(exported);
  const { id, ...metadata } = topic;
  const { id: restoredId, ...restoredMetadata } = (await restored.snapshot()).topics[0];
  assert.notEqual(restoredId, id);
  assert.deepEqual(restoredMetadata, metadata);
  await restored.importBackup(exported);
  assert.equal((await restored.snapshot()).topics.length, 1);
  for (const version of [1, 2]) {
    await restored.importBackup(JSON.stringify(backup([], { version, ...(version === 2 ? { categories: [] } : {}) })));
    assert.equal((await restored.snapshot()).topics.length, 1);
  }
});

test("topic merge keeps current IDs on name matches and prevents incoming ID collisions", () => {
  const topic = { id: "current", title: "Explore", createdAt: EARLY, updatedAt: MIDDLE };
  const merged = mergeTopics([topic], [
    { ...topic, id: "untrusted", title: "EXPLORE", updatedAt: LATE },
    { ...topic, title: "Another", updatedAt: LATE }
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "current");
  assert.equal(merged[0].title, "EXPLORE");
  assert.equal(merged[0].createdAt, EARLY);
  assert.notEqual(merged[1].id, "current");
  assert.equal(mergeTopics([topic], [{ ...topic, title: "EXPLORE" }])[0].title, "Explore");
});

test("invalid and quota-failing topic imports roll back topics, links, categories and names", async () => {
  const { library, indexedDB } = makeLibrary();
  await library.saveTopic("Keep");
  const before = await library.snapshot();
  const topic = { id: "incoming", title: "Imported", createdAt: EARLY, updatedAt: MIDDLE };
  const incoming = backup([record({ categoryId: "custom", title: "Name", customTitle: "Name" })],
    { version: 3, categories: [{ id: "custom", name: "New category" }], topics: [topic] });
  for (const topics of [null, [{ ...topic, url: "https://private.test/" }],
    [{ ...topic, screenshot: null }], [{ ...topic, title: "  " }],
    [{ ...topic, createdAt: LATE }], [topic, { ...topic, id: "other", title: "IMPORTED" }],
    Array(LIMITS.maxTopics + 1).fill(topic)]) {
    await assert.rejects(library.importBackup(JSON.stringify({ ...incoming, topics })));
    assert.deepEqual(await library.snapshot(), before);
  }
  const large = Array.from({ length: 450 }, (_, index) =>
    ({ ...topic, id: `topic-${index}`, title: `${index} ${"\u6f22".repeat(4000)}` }));
  assert.throws(() => validateBackup({ ...incoming, topics: large }), /5 MiB/);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.importBackup(JSON.stringify(incoming)), /quota/);
  assert.deepEqual(await library.snapshot(), before);
});

test("categories persist, resave reassigns one exact URL, and rename retains assignments", async () => {
  const { library, indexedDB } = makeLibrary();
  assert.deepEqual((await library.snapshot()).categories.map((item) => item.name), ["Work", "Personal", "Uncategorised"]);
  const category = await library.addCategory("  Research  ");
  const original = await library.save({ url: "https://example.com/", title: "Page", screenshot: capture() });
  assert.equal(original.categoryId, "work");
  const reassigned = await library.save({ url: original.url, title: "Page", categoryId: category.id });
  assert.equal(reassigned.id, original.id);
  assert.equal(reassigned.firstSavedAt, original.firstSavedAt);
  assert.deepEqual(reassigned.screenshot, original.screenshot);
  await library.renameCategory(category.id, "References");
  const reopened = new Library({ databaseName: "test-library", indexedDB });
  assert.equal((await reopened.list()).length, 1);
  assert.equal((await reopened.list())[0].categoryId, category.id);
  assert.equal((await reopened.snapshot()).categories.find((item) => item.id === category.id).name, "References");
});

test("category names are unique, reserved, bounded and validated atomically across clients", async () => {
  const { library, indexedDB } = makeLibrary();
  for (const name of ["", "   ", " work ", "PERSONAL", "Uncategorised", "Add category", "bad\nname", "a".repeat(81)]) {
    await assert.rejects(library.addCategory(name), /name/i);
  }
  const category = await library.addCategory("Café");
  await assert.rejects(library.addCategory("Cafe\u0301"), /unique/);
  await assert.rejects(library.renameCategory(category.id, "Work"), /unique/);
  await assert.rejects(library.renameCategory("work", "Other"), /custom category/);
  await assert.rejects(library.deleteCategory("personal"), /custom category/);
  const other = new Library({ databaseName: "test-library", indexedDB });
  const results = await Promise.allSettled([library.addCategory("Projects"), other.addCategory(" projects ")]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const before = await library.snapshot();
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.renameCategory(category.id, "Must not persist"), /quota/);
  assert.deepEqual(await library.snapshot(), before);
});

test("category deletion moves only affected links and quota failure cannot partially reassign", async () => {
  const { library, indexedDB } = makeLibrary();
  const category = await library.addCategory("Archive");
  const first = await library.save({ url: "https://example.com/", title: "Original", categoryId: category.id, screenshot: capture() });
  await library.rename(first.url, "Custom name");
  await library.save({ url: "https://other.test/", title: "Personal", categoryId: "personal" });
  const before = await library.snapshot();
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.deleteCategory(category.id), /quota/);
  assert.deepEqual(await library.snapshot(), before);
  assert.equal((await library.deleteCategory(category.id)).movedCount, 1);
  const after = await library.snapshot();
  assert(!after.categories.some((item) => item.id === category.id));
  const moved = after.saved.find((item) => item.id === first.id);
  assert.equal(moved.categoryId, "uncategorised");
  assert.equal(moved.title, "Custom name");
  assert.equal(moved.firstSavedAt, first.firstSavedAt);
  assert.deepEqual(moved.screenshot, first.screenshot);
  assert.equal(after.saved.find((item) => item.url === "https://other.test/").categoryId, "personal");
  await assert.rejects(library.save({ url: first.url, title: "Page", categoryId: category.id }), /no longer exists/);
  assert.deepEqual(await library.snapshot(), after);
});

test("category backups round-trip empty categories, remap IDs by name and accept legacy backups", async () => {
  const { library } = makeLibrary();
  const research = await library.addCategory("Research");
  await library.addCategory("Empty category");
  await library.save({ url: "https://example.com/", title: "Page", categoryId: research.id, screenshot: capture() });
  const exported = await library.exportBackup();
  const parsed = JSON.parse(exported);
  assert.equal(parsed.version, 3);
  assert.equal(assertBackupBudget(parsed.records, LIMITS.maxBackupBytes, parsed.categories, parsed.topics), Buffer.byteLength(exported));
  const { library: restored } = makeLibrary();
  const existing = await restored.addCategory("research");
  await restored.importBackup(exported);
  assert.equal((await restored.list())[0].categoryId, existing.id);
  assert.equal((await restored.snapshot()).categories.length, 5);
  assert.deepEqual((await restored.list())[0].screenshot, capture());
  await restored.importBackup(JSON.stringify(backup([record({ url: "https://legacy.test/" })])));
  assert.equal((await restored.list()).find((item) => item.url === "https://legacy.test/").categoryId, "uncategorised");
  await restored.save({ url: "https://example.com/", title: "New", categoryId: "personal" });
  await restored.importBackup(exported);
  assert.equal((await restored.list()).find((item) => item.url === "https://example.com/").categoryId, "personal",
    "Timestamp ties keep the current category.");
});

test("invalid and quota-failing category imports preserve categories, links and names", async () => {
  const { library, indexedDB } = makeLibrary();
  await library.save({ url: "https://example.com/", title: "Keep" });
  const before = await library.snapshot();
  const incoming = backup([record({ categoryId: "custom" })],
    { version: 2, categories: [{ id: "custom", name: "Imported" }] });
  for (const categories of [[{ id: "custom", name: "Work" }],
    [{ id: "work", name: "Custom" }], [{ id: "other", name: "Other" }],
    [{ id: "custom", name: "Imported" }, { id: "second", name: " imported " }]]) {
    await assert.rejects(library.importBackup(JSON.stringify({ ...incoming, categories })), /unique|no longer exists/);
    assert.deepEqual(await library.snapshot(), before);
  }
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.importBackup(JSON.stringify(incoming)), /quota/);
  assert.deepEqual(await library.snapshot(), before);
});

test("imports cannot exceed the combined custom-category limit", async () => {
  const { library } = makeLibrary();
  await library.addCategory("Existing");
  const before = await library.snapshot();
  const categories = Array.from({ length: LIMITS.maxCategories }, (_, index) =>
    ({ id: `category-${index}`, name: `Imported ${index}` }));
  const incoming = backup([], { version: 2, categories });
  await assert.rejects(library.previewImport(JSON.stringify(incoming)), /at most 100/);
  await assert.rejects(library.importBackup(JSON.stringify(incoming)), /at most 100/);
  assert.deepEqual(await library.snapshot(), before);
});

test("rename applies to unsaved URL and remains after save and page-title changes", async () => {
  const { library } = makeLibrary();
  const url = "https://example.com/";
  await library.rename(url, "  Research notes  ");
  assert.equal((await library.names())[url], "Research notes");
  assert.equal((await library.list()).length, 0);
  const first = await library.save({ url, title: "Website title", screenshot: capture() });
  assert.equal(first.title, "Research notes");
  assert.equal(first.customTitle, first.title);
  await library.save({ url, title: "Changed website title" });
  const renamed = (await library.list())[0];
  assert.equal(renamed.id, first.id);
  assert.deepEqual(renamed.screenshot, first.screenshot);
  const snapshot = await library.snapshot();
  assert.equal(snapshot.saved[0].title, snapshot.names[first.url]);
  assert.equal(renamed.title, "Research notes");
});

test("saved rename preserves metadata/image and custom name round-trips through backup", async () => {
  const { library } = makeLibrary();
  const first = await library.save({ url: "https://example.com/", title: "Original", screenshot: capture() });
  await library.rename(first.url, "New name");
  const renamed = (await library.list())[0];
  assert.equal(renamed.id, first.id);
  assert.equal(renamed.firstSavedAt, first.firstSavedAt);
  assert.deepEqual(renamed.screenshot, first.screenshot);
  const { library: restored } = makeLibrary();
  await restored.importBackup(await library.exportBackup());
  assert.equal((await restored.list())[0].title, "New name");
  assert.equal((await restored.names())[first.url], "New name");
  await restored.save({ url: first.url, title: "Website title" });
  assert.equal((await restored.list())[0].title, "New name");
});

test("failed and invalid rename leaves both library and aliases unchanged", async () => {
  const { library, indexedDB } = makeLibrary();
  const first = await library.save({ url: "https://example.com/", title: "Original" });
  for (const title of ["", "   ", "a".repeat(LIMITS.maxTitleLength + 1)]) {
    await assert.rejects(library.rename(first.url, title), /name/i);
  }
  await assert.rejects(library.rename("javascript:alert(1)", "Bad"), /unsafe/);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.rename(first.url, "Not committed"), /quota/i);
  assert.equal((await library.list())[0].title, "Original");
  assert.deepEqual(await library.names(), {});
});

test("backup custom names remain explicit and ordinary metadata cannot erase them", () => {
  const named = record({ title: "My name", customTitle: "My name" });
  const [kept] = mergeRecords([named], [record({ title: "Updated page title", lastSavedAt: LATE })]);
  assert.equal(kept.title, "My name");
  assert.equal(kept.customTitle, "My name");
  const [renamed] = mergeRecords([named], [record({ title: "Imported name", customTitle: "Imported name", lastSavedAt: LATE })]);
  assert.equal(renamed.title, "Imported name");
  assert.throws(() => validateBackup(backup([record({ title: "Mismatch", customTitle: "Other" })])), /customTitle/);
});

test("backup validation preserves exact URLs including case, query, and hash", () => {
  const urls = ["https://example.com/", "https://example.com/?x=1", "https://example.com/?x=2",
    "https://example.com/#one", "https://example.com/#two", "https://EXAMPLE.com/"];
  const restored = validateBackup(JSON.stringify(backup(urls.map((url, index) =>
    record({ id: `id-${index}`, url, screenshot: capture(url) })))));
  assert.deepEqual(restored.records.map(value => value.url), urls);
  assert.equal(restored.records[0].screenshot.dataUrl, PNG);
  assert.equal(mergeRecords([], restored.records).length, urls.length);
});

test("merge uses latest metadata, earliest first-save and independently latest screenshot", () => {
  const original = record({ screenshot: capture(undefined, LATE) });
  const incoming = record({ id: "untrusted", title: "Updated", firstSavedAt: "2024-01-01T00:00:00.000Z",
    lastSavedAt: LATE, screenshot: capture(undefined, EARLY) });
  const [merged] = mergeRecords([original], [incoming]);
  assert.equal(merged.id, original.id);
  assert.equal(merged.title, "Updated");
  assert.equal(merged.firstSavedAt, incoming.firstSavedAt);
  assert.equal(merged.lastSavedAt, LATE);
  assert.deepEqual(merged.screenshot, original.screenshot);
  assert.equal(original.title, "Original");
});

test("merge ties retain existing metadata/image; absent images never erase captures", () => {
  const original = record({ screenshot: capture() });
  const [tied] = mergeRecords([original], [record({ title: "Tie", screenshot: capture() })]);
  assert.equal(tied.title, "Original");
  assert.deepEqual(tied.screenshot, original.screenshot);
  const [withoutImage] = mergeRecords([original], [record({ title: "New", lastSavedAt: LATE })]);
  assert.deepEqual(withoutImage.screenshot, original.screenshot);
  const [newImage] = mergeRecords([original], [record({ lastSavedAt: EARLY, firstSavedAt: EARLY,
    screenshot: capture(undefined, LATE) })]);
  assert.equal(newImage.title, "Original");
  assert.equal(newImage.screenshot.capturedAt, LATE);
});

test("new imported IDs are generated, cannot overwrite an unrelated existing record", () => {
  const incoming = record({ url: "https://other.example/", id: "existing-id" });
  const merged = mergeRecords([record()], [incoming]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "existing-id");
  assert.notEqual(merged[1].id, "existing-id");
  const generated = mergeRecords([], [record(), incoming]);
  assert.equal(new Set(generated.map(value => value.id)).size, 2);
});

test("unsafe and malformed backup URLs are explicitly rejected, safe unsupported URLs retained", () => {
  for (const url of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,hello",
    "vbscript:msgbox(1)", "https:example.com", "http://", "https://exa mple.com/",
    " https://example.com/", "https://example.com/%zz", "https:\\\\example.com",
    "java\nscript:alert(1)", "/relative"]) {
    assert.throws(() => validateBackup(backup([record({ url })])), /URL|unsafe|absolute|HTTP/);
  }
  for (const url of ["edge://settings/", "about:blank", "file:///C:/notes.txt", "mailto:someone@example.com"]) {
    assert.equal(validateBackup(backup([record({ url })])).records[0].url, url);
  }
});

test("schema, version, dates, duplicate URLs, counts and image validation reject invalid backups", () => {
  const badRecords = [
    record({ title: 5 }), record({ firstSavedAt: LATE, lastSavedAt: EARLY }),
    record({ firstSavedAt: "2025-02-30T00:00:00.000Z" }),
    record({ lastSavedAt: "yesterday" }),
    record({ screenshot: undefined }),
    record({ screenshot: capture("https://wrong.example/") }),
    record({ screenshot: { ...capture(), width: 0 } }),
    record({ screenshot: { ...capture(), height: LIMITS.maxImageDimension + 1 } }),
    record({ screenshot: { ...capture(), capturedAt: "not a timestamp" } }),
    record({ screenshot: { ...capture(), dataUrl: "data:image/svg+xml;base64,PHN2Zy8+" } }),
    record({ screenshot: { ...capture(), dataUrl: "data:image/png;base64,aGVsbG8=" } }),
    record({ screenshot: { ...capture(), dataUrl: PNG.replace("II=", "IJ=") } }),
    record({ screenshot: { ...capture(), dataUrl: PNG.slice(0, -1) } }),
  ];
  for (const bad of badRecords) assert.throws(() => validateBackup(backup([bad])));
  assert.throws(() => validateBackup("{ broken"), /JSON/);
  assert.throws(() => validateBackup(backup([], { version: 4 })), /version/);
  assert.throws(() => validateBackup(backup([], { format: "other" })), /format/);
  assert.throws(() => validateBackup(backup([record(), record()])), /duplicates/);
  assert.throws(() => validateBackup(backup(Array(LIMITS.maxRecords + 1).fill(record()))), /at most/);
  assert.throws(() => validateBackup(" ".repeat(LIMITS.maxBackupBytes + 1)), /file limit/);
});

test("individual images and aggregate library image budgets are enforced", () => {
  const largePng = Buffer.alloc(LIMITS.maxImageBytes);
  Buffer.from(PNG.split(",")[1], "base64").copy(largePng);
  const dataUrl = `data:image/png;base64,${largePng.toString("base64")}`;
  const values = Array.from({ length: 52 }, (_, index) => {
    const url = `https://example.com/${index}`;
    return record({ id: `id-${index}`, url, screenshot: { ...capture(url), dataUrl } });
  });
  assert.equal(validateBackup(backup([values[0]])).records.length, 1);
  assert.throws(() => validateBackup(backup(values)), /total image budget/);
  assert.throws(() => mergeRecords(values.slice(0, 26), values.slice(26)), /total image budget/);
  const oversized = `data:image/png;base64,${Buffer.alloc(LIMITS.maxImageBytes + 1).toString("base64")}`;
  assert.throws(() => validateBackup(backup([record({ screenshot: { ...capture(), dataUrl: oversized } })])),
    /image limit/);
});

test("export budget exactly includes envelope, UTF-8, JSON escaping, images and indentation", () => {
  const collections = [[], [record()], [
    record({ title: '中文 😀 "quoted"\n\\path', screenshot: capture() }),
    record({ id: "second", url: "https://example.com/中文?q=😀" }),
  ]];
  for (const values of collections) {
    const text = JSON.stringify(backup(values, { format: "tabcove" }), null, 2);
    const expected = Buffer.byteLength(text, "utf8");
    assert.equal(assertBackupBudget(values), expected);
    assert.equal(assertBackupBudget(values, expected), expected);
    assert.throws(() => assertBackupBudget(values, expected - 1), /backup file limit/);
  }
});

test("merges reject combined serialized libraries larger than the backup budget", () => {
  const title = "漢".repeat(LIMITS.maxTitleLength);
  const values = Array.from({ length: 4100 }, (_, index) =>
    record({ id: `id-${index}`, url: `https://example.com/${index}`, title }));
  const existing = values.slice(0, 2050);
  const incoming = values.slice(2050);
  assert.ok(assertBackupBudget(existing) < LIMITS.maxBackupBytes);
  assert.ok(assertBackupBudget(incoming) < LIMITS.maxBackupBytes);
  assert.throws(() => mergeRecords(existing, incoming), /backup file limit/);
  assert.equal(existing[0].title, title);
  assert.equal(existing.length, 2050);
});

test("JPEG and WebP signatures are accepted only with matching MIME and valid containers", () => {
  const jpeg = "data:image/jpeg;base64,/9j/2Q==";
  const webpBytes = Buffer.alloc(20);
  webpBytes.write("RIFF");
  webpBytes.writeUInt32LE(12, 4);
  webpBytes.write("WEBPVP8 ", 8);
  const webp = `data:image/webp;base64,${webpBytes.toString("base64")}`;
  for (const dataUrl of [jpeg, webp]) {
    assert.equal(validateBackup(backup([record({ screenshot: { ...capture(), dataUrl } })]))
      .records[0].screenshot.dataUrl, dataUrl);
  }
  assert.throws(() => validateBackup(backup([record({
    screenshot: { ...capture(), dataUrl: jpeg.replace("jpeg", "png") },
  })])), /signature/);
  webpBytes.writeUInt32LE(100, 4);
  assert.throws(() => validateBackup(backup([record({
    screenshot: { ...capture(), dataUrl: `data:image/webp;base64,${webpBytes.toString("base64")}` },
  })])), /signature/);
});

test("save deduplicates exact URLs and retains old images unless valid newer captures exist", async () => {
  const { library } = makeLibrary();
  const first = await library.save({ url: "https://example.com/", title: "First", screenshot: capture() });
  const second = await library.save({ url: first.url, title: "Second" });
  assert.equal(second.id, first.id);
  assert.equal(second.firstSavedAt, first.firstSavedAt);
  assert.equal(second.title, "Second");
  assert.deepEqual(second.screenshot, first.screenshot);
  const older = await library.save({ url: first.url, title: "Third", screenshot: capture(undefined, EARLY) });
  assert.deepEqual(older.screenshot, first.screenshot);
  await assert.rejects(library.save({
    url: first.url, title: "Fourth", screenshot: capture("https://wrong.example/"),
  }), /exactly match/);
  assert.deepEqual((await library.list())[0], older);
  const refreshed = await library.save({ url: first.url, title: "Fifth", screenshot: capture(undefined, LATE) });
  assert.equal(refreshed.screenshot.capturedAt, LATE);
  await library.save({ url: `${first.url}?x=1#fragment`, title: "Distinct" });
  assert.equal((await library.list()).length, 2);
  await assert.rejects(library.save({ url: "edge://settings/", title: "Unsupported" }), /HTTP or HTTPS/);
});

test("concurrent saves/imports serialize read and write without lost updates", async () => {
  const { library, indexedDB } = makeLibrary();
  const other = new Library({ databaseName: "test-library", indexedDB });
  const committedSaves = [];
  const trackSave = promise => promise.then(value => {
    committedSaves.push(value);
    return value;
  });
  await Promise.all([
    trackSave(library.save({ url: "https://example.com/", title: "First", screenshot: capture() })),
    trackSave(other.save({ url: "https://example.com/", title: "Second" })),
    library.importBackup(JSON.stringify(backup([record({ id: "collision", url: "https://other.example/" })]))),
  ]);
  const saved = await library.list();
  assert.equal(saved.length, 2);
  assert.equal(saved.find(value => value.url === "https://example.com/").title, committedSaves.at(-1).title);
  assert.equal(committedSaves[0].id, committedSaves[1].id);
  assert.deepEqual(saved.find(value => value.url === "https://example.com/").screenshot, capture());
});

test("preview/import counts unsupported records and round trip restores full metadata/images", async () => {
  const { library, indexedDB } = makeLibrary();
  await library.save({ url: "https://example.com/", title: "Saved", screenshot: capture() });
  const text = JSON.stringify(backup([record(), record({ id: "other", url: "edge://settings/" })]));
  const counts = { newCount: 1, overlapCount: 1, unsupportedCount: 1, total: 2 };
  assert.deepEqual(await library.previewImport(text), counts);
  assert.equal((await library.list()).length, 1);
  assert.deepEqual(await library.importBackup(text), counts);
  const exported = await library.exportBackup();
  const restored = new Library({ databaseName: "restored", indexedDB });
  await restored.importBackup(exported);
  const withoutIds = values => values.map(({ id, ...value }) => value);
  assert.deepEqual(withoutIds(await restored.list()), withoutIds(await library.list()));
});

test("invalid imports and failing transactions leave persisted state unchanged", async () => {
  const { library, indexedDB } = makeLibrary();
  const saved = await library.save({ url: "https://example.com/", title: "Keep", screenshot: capture() });
  const before = await library.list();
  await assert.rejects(library.importBackup(JSON.stringify(backup([
    record({ url: "https://other.example/" }), record({ id: "bad", url: "javascript:alert(1)" }),
  ]))), /unsafe/);
  assert.deepEqual(await library.list(), before);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.importBackup(JSON.stringify(backup([
    record({ title: "Overwrite", lastSavedAt: "2099-01-01T00:00:00.000Z" }),
    record({ url: "https://new.example/" }),
  ]))), /quota failure/);
  assert.deepEqual(await library.list(), before);
  indexedDB.state.failNextWrite = true;
  await assert.rejects(library.save({ url: saved.url, title: "Must not persist" }), /quota failure/);
  assert.deepEqual(await library.list(), before);
  assert.equal(await library.delete(["missing", saved.id, saved.id]), 1);
  assert.deepEqual(await library.list(), []);
});

test("missing IndexedDB fails explicitly without an in-memory persistence fallback", async () => {
  const library = new Library({ indexedDB: false, databaseName: "missing" });
  await assert.rejects(library.list(), /IndexedDB is unavailable/);
});

test("failed database opens reject explicitly and can be retried", async () => {
  const working = memoryIndexedDB();
  let calls = 0;
  const library = new Library({
    databaseName: "retry",
    indexedDB: {
      open(name, version) {
        calls++;
        if (calls > 1) return working.open(name, version);
        const request = {};
        queueMicrotask(() => {
          request.error = new Error("Open failed");
          request.onerror();
        });
        return request;
      },
    },
  });
  await assert.rejects(library.list(), /Open failed/);
  assert.deepEqual(await library.list(), []);
});

test("a blocked database open rejects, closes late connections and allows retry", async () => {
  const working = memoryIndexedDB();
  let lateRequest;
  let closed = false;
  const library = new Library({
    databaseName: "blocked",
    indexedDB: {
      open(name, version) {
        if (lateRequest) return working.open(name, version);
        lateRequest = {};
        queueMicrotask(() => lateRequest.onblocked());
        return lateRequest;
      },
    },
  });
  await assert.rejects(library.list(), /blocked/);
  assert.deepEqual(await library.list(), []);
  lateRequest.result = { close() { closed = true; } };
  lateRequest.onsuccess();
  assert.equal(closed, true);
});

test("browser imports decode images before storage, validate dimensions and close bitmaps", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const { library } = makeLibrary();
  let release;
  let closed = 0;
  const calls = [];
  let decodedWidth = 1;
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async blob => {
      calls.push(blob);
      if (release) await release.promise;
      return { width: decodedWidth, height: 1, close() { closed++; } };
    },
  });
  try {
    let resolveDecode;
    release = { promise: new Promise(resolve => { resolveDecode = resolve; }) };
    const text = JSON.stringify(backup([record({ screenshot: capture() })]));
    const pending = library.importBackup(text);
    assert.equal(calls.length, 1);
    assert.equal(library.opening, null);
    assert.equal(calls[0].type, "image/png");
    assert.equal(calls[0].size, Buffer.from(PNG.split(",")[1], "base64").length);
    resolveDecode();
    await pending;
    release = null;
    assert.equal(closed, 1);
    const before = await library.list();
    decodedWidth = 2;
    await assert.rejects(library.previewImport(text), /decoded dimensions/);
    await assert.rejects(library.importBackup(text), /decoded dimensions/);
    await assert.rejects(library.save({
      url: "https://example.com/", title: "Must not replace", screenshot: capture(),
    }), /decoded dimensions/);
    assert.equal(closed, 4);
    assert.deepEqual(await library.list(), before);
    decodedWidth = 1;
    assert.deepEqual(await library.previewImport(text),
      { newCount: 0, overlapCount: 1, unsupportedCount: 0, total: 1 });
    assert.equal(closed, 5);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "createImageBitmap", descriptor);
    else delete globalThis.createImageBitmap;
  }
});

test("browser decoder rejection is explicit and leaves an existing library unchanged", async () => {
  const { library } = makeLibrary();
  await library.save({ url: "https://example.com/", title: "Keep" });
  const before = await library.list();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    value: async () => { throw new Error("Invalid JPEG"); },
  });
  try {
    const screenshot = { ...capture(), dataUrl: "data:image/jpeg;base64,/9j/2Q==" };
    const text = JSON.stringify(backup([record({ screenshot })]));
    await assert.rejects(library.previewImport(text), /cannot be decoded.*Invalid JPEG/);
    await assert.rejects(library.importBackup(text), /cannot be decoded.*Invalid JPEG/);
    await assert.rejects(library.save({ url: "https://example.com/", title: "Wrong", screenshot }),
      /cannot be decoded.*Invalid JPEG/);
    assert.deepEqual(await library.list(), before);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "createImageBitmap", descriptor);
    else delete globalThis.createImageBitmap;
  }
});

test("old edge-tab-manager backups import and are normalised to the tabcove format", () => {
  assert.equal(validateBackup(backup()).format, "tabcove");
  assert.equal(validateBackup(backup([record()], { format: "tabcove" })).format, "tabcove");
  assert.throws(() => validateBackup(backup([record()], { format: "other" })), /Backup format/);
});

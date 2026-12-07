export const PREVIEW_BUDGET = 100 * 1024 * 1024;
export const previewKey = (tab) => `${tab.id}|${tab.url}`;

export function matchPreviews(records, tabs) {
  const exact = new Map(records.map((record) => [record.key, record]));
  const latest = new Map();
  for (const record of records) {
    if (!latest.has(record.url) ||
        record.screenshot.capturedAt > latest.get(record.url).screenshot.capturedAt) {
      latest.set(record.url, record);
    }
  }
  return new Map(tabs.map((tab) => [tab.id, exact.get(previewKey(tab)) || latest.get(tab.url) || null]));
}

export function planPreviewWrite(records, entry, tabs, maxBytes = PREVIEW_BUDGET) {
  if (!entry.screenshot || entry.screenshot.url !== entry.url) {
    throw new Error("A persistent preview must contain a successful capture of its exact URL.");
  }
  const byKey = new Map(records.map((record) => [record.key, record]));
  const existing = byKey.get(entry.key);
  if (!existing || entry.screenshot.capturedAt >= existing.screenshot.capturedAt) byKey.set(entry.key, entry);
  const activeUrls = new Set(tabs.map((tab) => tab.url));
  activeUrls.add(entry.url);
  const activeKeys = new Set(tabs.map(previewKey));
  activeKeys.add(entry.key);
  const latest = new Map();
  for (const record of byKey.values()) {
    if (!latest.has(record.url) ||
        record.screenshot.capturedAt > latest.get(record.url).screenshot.capturedAt) {
      latest.set(record.url, record);
    }
  }
  const next = [...byKey.values()].filter((record) => activeUrls.has(record.url) &&
    (activeKeys.has(record.key) || latest.get(record.url).key === record.key));
  const bytes = next.reduce((total, record) => total + new TextEncoder().encode(JSON.stringify(record)).byteLength, 0);
  if (bytes > maxBytes) {
    throw new Error("Live preview storage is full. Existing screenshots were kept; close unused tabs before capturing more.");
  }
  return next;
}

export class PreviewStore {
  constructor({ databaseName = "edge-tab-manager-previews", indexedDB = globalThis.indexedDB,
    maxBytes = PREVIEW_BUDGET } = {}) {
    this.databaseName = databaseName;
    this.indexedDB = indexedDB;
    this.maxBytes = maxBytes;
    this.opening = null;
  }

  async open() {
    if (!this.indexedDB) throw new Error("IndexedDB is unavailable; screenshots cannot be persisted.");
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        const request = this.indexedDB.open(this.databaseName, 1);
        let blocked = false;
        request.onupgradeneeded = () => request.result.createObjectStore("previews", { keyPath: "key" });
        request.onerror = () => { this.opening = null; reject(request.error); };
        request.onblocked = () => {
          blocked = true;
          this.opening = null;
          reject(new Error("Preview database is blocked. Close other dashboard instances and reload."));
        };
        request.onsuccess = () => {
          const database = request.result;
          if (blocked) { database.close(); return; }
          database.onversionchange = () => { database.close(); this.opening = null; };
          resolve(database);
        };
      });
    }
    return this.opening;
  }

  async transact(mode, action) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("previews", mode);
      const store = transaction.objectStore("previews");
      let result;
      let error;
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = (event) => { error ??= event.target.error || transaction.error; };
      transaction.onabort = () => reject(error || transaction.error || new Error("Preview transaction aborted."));
      const request = store.getAll();
      request.onsuccess = () => {
        try { result = action(request.result, store); }
        catch (cause) { error = cause; transaction.abort(); }
      };
    });
  }

  async forTabs(tabs) {
    return this.transact("readonly", (records) => matchPreviews(records, tabs));
  }

  async get(key) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("previews", "readonly");
      const request = transaction.objectStore("previews").get(key);
      transaction.oncomplete = () => resolve(request.result || null);
      transaction.onabort = () => reject(transaction.error || new Error("Preview read aborted."));
    });
  }

  async put(tab, screenshot, activeTabs) {
    return this.transact("readwrite", (records, store) => {
      const entry = { key: previewKey(tab), url: tab.url, screenshot };
      const next = planPreviewWrite(records, entry, activeTabs, this.maxBytes);
      const keep = new Set(next.map((record) => record.key));
      for (const record of records) if (!keep.has(record.key)) store.delete(record.key);
      store.put(next.find((record) => record.key === entry.key));
    });
  }
}

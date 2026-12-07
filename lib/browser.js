import { PreviewStore } from "./previews.js";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const isWebUrl = (url) => {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};

export function visibleItems(items, { query = "", windowId = "", categoryId = "", sort = "order" } = {}) {
  const needle = query.toLocaleLowerCase().trim();
  return items.filter((item) =>
    (!windowId || String(item.windowId) === String(windowId)) &&
    (!categoryId || (item.categoryId ?? "uncategorised") === categoryId) &&
    `${item.title} ${item.originalTitle || ""} ${item.url || ""}`.toLocaleLowerCase().includes(needle)
  ).sort((a, b) => {
    if (sort === "title") return a.title.localeCompare(b.title) || (a.url || "").localeCompare(b.url || "");
    if (sort === "newest") return (b.lastSavedAt ?? b.updatedAt).localeCompare(a.lastSavedAt ?? a.updatedAt);
    if (sort === "oldest") return (a.lastSavedAt ?? a.updatedAt).localeCompare(b.lastSavedAt ?? b.updatedAt);
    return a.windowId - b.windowId || a.index - b.index;
  });
}

export function reconcileSelection(selection, items) {
  const ids = new Set(items.map((item) => item.id));
  return new Set([...selection].filter((id) => ids.has(id)));
}

export function groupSavedItems(items, categories) {
  const groups = new Map(categories.map((category) => [category.id, { ...category, items: [] }]));
  for (const item of items) {
    const group = groups.get(item.categoryId ?? "uncategorised");
    if (!group) throw new Error("A saved link refers to an unavailable category. Refresh the dashboard.");
    group.items.push(item);
  }
  return [...groups.values()].filter((group) => group.items.length);
}

export class BrowserManager {
  constructor(api, library, previewStore = new PreviewStore()) {
    this.api = api;
    this.library = library;
    this.previewStore = previewStore;
    this.busy = false;
    this.captureRun = null;
    this.autoCaptureBusy = false;
    this.lastCaptureAt = 0;
    this.previewQueue = Promise.resolve();
    this.dashboardUrl = api.runtime.getURL("dashboard.html");
  }

  eligible(tab) {
    return !tab.incognito && !!tab.url && !tab.url.startsWith(this.dashboardUrl);
  }

  async inventory(names = null, includeImageData = true) {
    const windows = await this.api.windows.getAll({ populate: true, windowTypes: ["normal"] });
    const normal = windows.filter((win) => !win.incognito).sort((a, b) => a.id - b.id);
    const allTabs = normal.flatMap((win) => win.tabs.filter((tab) => this.eligible(tab)));
    const previews = await this.previewStore.forTabs(allTabs);
    const statuses = (await this.api.storage.session.get("previewStatuses")).previewStatuses || {};
    names ??= await this.library.names();
    const tabs = [];
    const labels = normal.map((win, index) => {
      const active = win.tabs.find((tab) => tab.active);
      const label = `Window ${index + 1} · ${active?.title || "Edge"}`;
      for (const tab of win.tabs.filter((item) => this.eligible(item))) {
        const current = previews.get(tab.id);
        const status = statuses[tab.id]?.url === tab.url ? statuses[tab.id] : null;
        tabs.push({
          id: tab.id, windowId: win.id, index: tab.index, title: names[tab.url] || tab.title || tab.url,
          originalTitle: tab.title || tab.url, customTitle: names[tab.url] || null,
          url: tab.url, pinned: tab.pinned, active: tab.active, discarded: tab.discarded,
          windowLabel: label, screenshot: !current?.screenshot ? null : includeImageData ? current.screenshot : {
            url: current.screenshot.url, capturedAt: current.screenshot.capturedAt,
            width: current.screenshot.width, height: current.screenshot.height, previewKey: current.key
          },
          captureStatus: status?.status || (current?.screenshot ? "Captured" : isWebUrl(tab.url) ? "Missing" : "Unsupported"),
          captureError: status?.error || null
        });
      }
      return { id: win.id, label, count: win.tabs.filter((tab) => this.eligible(tab)).length };
    });
    return { tabs, windows: labels };
  }

  async hasCapturePermission() {
    // Safari can report false here although every website is allowed. It enforces
    // site access itself, so attempt the capture and surface any real error.
    if (this.dashboardUrl.startsWith("safari-web-extension:")) return true;
    return this.api.permissions.contains({ origins: ["<all_urls>"] });
  }

  async putPreview(tab, screenshot, status, error = null) {
    return this.updatePreviews(async (statuses) => {
      if (screenshot) {
        const windows = await this.api.windows.getAll({ populate: true, windowTypes: ["normal"] });
        const activeTabs = windows.filter((win) => !win.incognito)
          .flatMap((win) => win.tabs.filter((item) => this.eligible(item)));
        await this.previewStore.put(tab, screenshot, activeTabs);
      }
      statuses[tab.id] = { url: tab.url, status, error };
      return statuses;
    });
  }

  async invalidate(tabId) {
    return this.updatePreviews(async (statuses) => {
      delete statuses[tabId];
      return statuses;
    });
  }

  updatePreviews(update) {
    const task = this.previewQueue.then(async () => {
      const { previewStatuses = {} } = await this.api.storage.session.get("previewStatuses");
      await this.api.storage.session.set({ previewStatuses: await update(previewStatuses) });
    });
    this.previewQueue = task.catch((error) => console.error("Preview cache update failed:", error));
    return task;
  }

  async getPreview(tab) {
    const previews = await this.previewStore.forTabs([tab]);
    return previews.get(tab.id)?.screenshot || null;
  }

  async migrateLegacyPreviews() {
    const { previews } = await this.api.storage.session.get("previews");
    if (!previews) return;
    const windows = await this.api.windows.getAll({ populate: true, windowTypes: ["normal"] });
    const tabs = windows.filter((win) => !win.incognito).flatMap((win) => win.tabs.filter((tab) => this.eligible(tab)));
    for (const tab of tabs) {
      const old = previews[tab.id];
      if (old?.url === tab.url) await this.putPreview(tab, old.screenshot, old.status);
    }
    await this.api.storage.session.remove("previews");
  }

  async readTarget(target) {
    const tab = await this.api.tabs.get(target.id);
    if (!this.eligible(tab)) throw new Error("Tab is outside the supported scope.");
    const win = await this.api.windows.get(tab.windowId);
    if (win.incognito || win.type !== "normal") throw new Error("Only normal profile windows are supported.");
    if (tab.url !== target.url) throw new Error("Tab navigated; refresh and select it again.");
    return tab;
  }

  async closeTarget(target, overridePinned) {
    const tab = await this.readTarget(target);
    if (tab.pinned && !overridePinned) throw new Error("Pinned tab protected; not closed.");
    await this.api.tabs.remove(tab.id);
    const remaining = await this.api.tabs.query({});
    if (remaining.some((item) => item.id === tab.id)) {
      throw new Error("Tab remains open, possibly because of an unsaved-form prompt.");
    }
  }

  async tabBatch(action, targets, { overridePinned = false, categoryId = "work" } = {}, progress = async () => {}) {
    const results = [];
    for (const target of targets) {
      let saved = false;
      try {
        const tab = await this.readTarget(target);
        if (action !== "save") {
          if (tab.pinned && !overridePinned) throw new Error("Pinned tab protected; not changed.");
        }
        if (action === "save" || action === "save-close") {
          if (!isWebUrl(tab.url)) throw new Error("Only HTTP/HTTPS links can be saved.");
          const screenshot = await this.getPreview(tab);
          await this.library.save({ url: tab.url, title: tab.title || tab.url, screenshot, categoryId });
          saved = true;
        }
        if (action === "close" || action === "save-close") {
          await this.closeTarget(target, overridePinned);
        }
        results.push({ id: target.id, title: target.title, ok: true });
      } catch (error) {
        results.push({ id: target.id, title: target.title, ok: false,
          error: `${saved ? "Saved, but not closed. " : ""}${error.message}` });
      }
      await progress(results);
    }
    return results;
  }

  async openSaved(ids, destination, progress = async () => {}) {
    const records = await this.library.list();
    const byId = new Map(records.map((record) => [record.id, record]));
    let windowId = destination === "new" ? null : Number(destination);
    if (windowId !== null) {
      const win = await this.api.windows.get(windowId);
      if (win.incognito || win.type !== "normal") throw new Error("Destination is no longer an eligible window.");
    }
    const results = [];
    for (const id of ids) {
      const record = byId.get(id);
      try {
        if (!record) throw new Error("Saved link no longer exists.");
        if (!isWebUrl(record.url)) throw new Error("Only HTTP/HTTPS links can be opened.");
        if (windowId === null) {
          const win = await this.api.windows.create({ url: record.url, type: "normal" });
          windowId = win.id;
        } else {
          const win = await this.api.windows.get(windowId);
          if (win.incognito || win.type !== "normal") throw new Error("Destination is no longer eligible.");
          await this.api.tabs.create({ windowId, url: record.url, active: false });
        }
        results.push({ id, title: record.title, ok: true });
      } catch (error) {
        results.push({ id, title: record?.title || id, ok: false, error: error.message });
        // Never reroute if the destination disappears.
        if (windowId !== null) {
          const available = await this.api.windows.getAll({ windowTypes: ["normal"] });
          if (!available.some((win) => win.id === windowId && !win.incognito)) {
            for (const rest of ids.slice(results.length)) {
              results.push({ id: rest, title: byId.get(rest)?.title || rest, ok: false,
                error: "Destination disappeared; choose another window." });
            }
            await progress(results);
            break;
          }
        }
      }
      await progress(results);
    }
    return results;
  }

  async topicBatch(targets, progress = async () => {}) {
    const results = [];
    for (const target of targets) {
      try {
        const tab = await this.readTarget(target);
        const topic = await this.library.saveTopic(tab.title || "");
        results.push({ id: target.id, title: topic.title, ok: true });
      } catch (error) {
        results.push({ id: target.id, title: target.title, ok: false, error: error.message });
      }
      await progress(results);
    }
    return results;
  }

  async captureOne(target, { manual = false } = {}) {
    const tab = await this.readTarget(target);
    if (!isWebUrl(tab.url)) {
      await this.putPreview(tab, null, "Unsupported");
      throw new Error("This page cannot be captured. HTTP/HTTPS pages only.");
    }
    if (!await this.hasCapturePermission()) {
      await this.putPreview(tab, null, "Permission Denied");
      throw new Error("Enable screenshot access first.");
    }
    if (!tab.active || tab.status !== "complete") throw new Error("Tab is not active and fully loaded.");
    if (!manual) {
      const win = await this.api.windows.get(tab.windowId);
      if (!win.focused || win.state === "minimized") return null;
    }
    await sleep(Math.max(0, 650 - (Date.now() - this.lastCaptureAt)));
    const before = await this.readTarget(target);
    if (!before.active || this.captureRun?.cancelled) throw new Error("Capture cancelled or active tab changed.");
    this.lastCaptureAt = Date.now();
    const dataUrl = await this.api.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 });
    const after = await this.readTarget(target);
    if (!after.active || this.captureRun?.cancelled) throw new Error("Active tab changed; screenshot discarded.");
    const response = await fetch(dataUrl);
    const bitmap = await createImageBitmap(await response.blob());
    const scale = Math.min(1, 720 / bitmap.width, 450 / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.65 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    const screenshot = {
      dataUrl: `data:image/jpeg;base64,${btoa(binary)}`,
      capturedAt: new Date().toISOString(), url: tab.url, width, height
    };
    await this.putPreview(tab, screenshot, "Captured");
    return screenshot;
  }

  observeActivation(info) {
    const run = this.captureRun;
    if (run && !run.restoring && run.expected.get(info.windowId) !== info.tabId) {
      run.cancelled = true;
      run.interrupted = true;
    }
  }

  observeFocus(windowId) {
    const run = this.captureRun;
    if (run && !run.restoring && windowId !== this.api.windows.WINDOW_ID_NONE &&
        windowId !== run.expectedFocus) {
      run.cancelled = true;
      run.interrupted = true;
    }
  }

  async captureBatch(targets, progress = async () => {}) {
    const startedAt = Date.now();
    const all = await this.api.windows.getAll({ populate: true, windowTypes: ["normal"] });
    const originals = new Map(all.map((win) => [win.id, win.tabs.find((tab) => tab.active)?.id]));
    const originalFocus = all.find((win) => win.focused)?.id;
    const run = { cancelled: false, interrupted: false, restoring: false,
      expected: new Map(originals), expectedFocus: originalFocus };
    this.captureRun = run;
    const results = [];
    try {
      for (const target of targets) {
        // A message-bound MV3 operation may be terminated at five minutes.
        if (results.length && Date.now() - startedAt > 240_000) {
          run.cancelled = true;
          break;
        }
        if (run.cancelled) break;
        try {
          await this.readTarget(target);
          run.expected.set(target.windowId, target.id);
          run.expectedFocus = target.windowId;
          const originalWindow = all.find((win) => win.id === target.windowId);
          await this.api.windows.update(target.windowId, originalWindow?.state === "minimized" ?
            { focused: true, state: "normal" } : { focused: true });
          if (run.cancelled) throw new Error("Capture interrupted by user activity.");
          await this.api.tabs.update(target.id, { active: true });
          let loaded = false;
          for (let attempt = 0; attempt < 40; attempt++) {
            if (run.cancelled) throw new Error("Capture cancelled.");
            const current = await this.readTarget(target);
            if (current.status === "complete" && current.active) { loaded = true; break; }
            await sleep(250);
          }
          if (!loaded) throw new Error("Page loading timed out; try again after visiting it.");
          await sleep(250);
          await this.captureOne(target, { manual: true });
          results.push({ id: target.id, title: target.title, ok: true });
        } catch (error) {
          const cache = (await this.api.storage.session.get("previewStatuses")).previewStatuses || {};
          if (cache[target.id]?.status !== "Permission Denied" && isWebUrl(target.url)) {
            await this.putPreview(target, null, "Capture Failed", error.message);
          }
          results.push({ id: target.id, title: target.title, ok: false, error: error.message });
        }
        await progress(results);
      }
      for (const target of targets.slice(results.length)) {
        results.push({ id: target.id, title: target.title, ok: false,
          error: run.interrupted ? "Cancelled after user changed focus." :
            "Capture stopped or cancelled. Capture Missing can continue the remaining tabs." });
      }
    } finally {
      run.restoring = true;
      const restorationErrors = [];
      if (!run.interrupted) {
        for (const [windowId, tabId] of originals) {
          if (!tabId) continue;
          try {
            const active = await this.api.tabs.query({ windowId, active: true });
            if (active[0]?.id === run.expected.get(windowId)) {
              await this.api.tabs.update(tabId, { active: true });
            }
            if (all.find((win) => win.id === windowId)?.state === "minimized") {
              await this.api.windows.update(windowId, { state: "minimized" });
            }
          } catch (error) {
            restorationErrors.push(`Could not restore Window ${windowId}: ${error.message}`);
          }
        }
        if (originalFocus) {
          try { await this.api.windows.update(originalFocus, { focused: true }); }
          catch (error) { restorationErrors.push(`Could not restore focus: ${error.message}`); }
        }
      }
      this.captureRun = null;
      for (const error of restorationErrors) results.push({ id: "restore", ok: false, title: "Focus restoration", error });
    }
    return results;
  }
}

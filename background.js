import { Library } from "./lib/library.js";
import { BrowserManager, sleep } from "./lib/browser.js";

const library = new Library();
// Safari rejects storage.session writes with "Exceeded storage quota". Only operation
// progress and capture status live there, so keep both in memory instead.
const memory = new Map();
const session = {
  get: async (key) => memory.has(key) ? { [key]: structuredClone(memory.get(key)) } : {},
  set: async (values) => {
    for (const [key, value] of Object.entries(values)) memory.set(key, structuredClone(value));
  },
  remove: async (key) => { memory.delete(key); }
};
const manager = new BrowserManager({ runtime: chrome.runtime, windows: chrome.windows, tabs: chrome.tabs,
  permissions: chrome.permissions, storage: { session } }, library);
const ready = (async () => {
  await manager.migrateLegacyPreviews();
  const { operation } = await session.get("operation");
  if (operation?.status === "running") {
    await session.set({ operation: { ...operation, status: "interrupted",
      error: "Operation interrupted. Refresh and inspect actual tabs before retrying; actions were not replayed." } });
  }
})();

function notify() {
  // There may be no dashboard listening; broadcast only to actual dashboard tabs.
  chrome.tabs.query({ url: manager.dashboardUrl }).then((tabs) => {
    if (tabs.length) chrome.runtime.sendMessage({ event: "changed" }).catch((error) => {
      if (!error.message.includes("Receiving end does not exist")) console.error("Dashboard notification:", error);
    });
  }).catch((error) => console.error("Dashboard discovery:", error));
}

async function autoCapture(tabId) {
  if (manager.busy || manager.autoCaptureBusy) return;
  manager.autoCaptureBusy = true;
  let target;
  try {
    await ready;
    const tab = await chrome.tabs.get(tabId);
    target = { id: tab.id, url: tab.url };
    if (!manager.eligible(tab) || !tab.active || tab.status !== "complete") return;
    if (!await manager.hasCapturePermission()) return;
    const screenshot = await manager.getPreview(tab);
    if (screenshot && Date.now() - Date.parse(screenshot.capturedAt) < 30_000) return;
    await manager.captureOne({ id: tab.id, url: tab.url });
    notify();
  } catch (error) {
    console.warn("Visit-time capture:", error.message);
    try {
      const tab = await chrome.tabs.get(tabId);
      if (manager.eligible(tab) && tab.url === target?.url) {
        await manager.putPreview(tab, null, "Capture Failed", error.message);
        notify();
      }
    } catch (stateError) {
      console.warn("Capture target unavailable:", stateError.message);
    }
  } finally {
    manager.autoCaptureBusy = false;
  }
}

chrome.action.onClicked.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: manager.dashboardUrl });
    if (tabs.length) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      await chrome.windows.update(tabs[0].windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: manager.dashboardUrl });
    }
  } catch (error) { console.error("Open dashboard:", error); }
});

chrome.tabs.onActivated.addListener((info) => {
  manager.observeActivation(info);
  notify();
  void autoCapture(info.tabId);
});
chrome.windows.onFocusChanged.addListener((id) => {
  manager.observeFocus(id);
  if (id === chrome.windows.WINDOW_ID_NONE) {
    const run = manager.captureRun;
    if (run && !run.restoring) {
      sleep(200).then(async () => {
        if (manager.captureRun !== run || run.restoring) return;
        const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
        if (!windows.some((win) => win.focused)) {
          run.cancelled = true;
          run.interrupted = true;
        }
      }).catch((error) => console.error("Capture focus check:", error));
    }
    return;
  }
  if (manager.busy) return;
  chrome.tabs.query({ windowId: id, active: true }).then((tabs) => {
    if (tabs[0]) void autoCapture(tabs[0].id);
  }).catch((error) => console.warn("Focused window unavailable:", error.message));
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url) manager.invalidate(id).then(notify).catch((error) => console.error("Invalidate preview:", error));
  else notify();
  if (change.status === "complete" && tab.active) void autoCapture(id);
});
chrome.tabs.onRemoved.addListener((id) => {
  manager.invalidate(id).then(notify).catch((error) => console.error("Remove preview:", error));
});
chrome.tabs.onCreated.addListener(notify);
chrome.tabs.onMoved.addListener(notify);
chrome.tabs.onAttached.addListener(notify);
chrome.tabs.onDetached.addListener(notify);
chrome.windows.onCreated.addListener(notify);
chrome.windows.onRemoved.addListener(notify);

async function dispatch(message) {
  await ready;
  if (message.command === "state") {
    const snapshot = await library.snapshot();
    const inventory = await manager.inventory(snapshot.names, false);
    const state = await session.get("operation");
    return { ...inventory, saved: snapshot.saved, categories: snapshot.categories, topics: snapshot.topics,
      permission: await manager.hasCapturePermission(), operation: state.operation || null };
  }
  if (message.command === "cancel") {
    if (manager.captureRun) manager.captureRun.cancelled = true;
    return {};
  }
  if (message.command === "dismiss") {
    if (manager.busy) throw new Error("Wait for the operation to finish.");
    await session.remove("operation");
    notify();
    return {};
  }
  if (message.command === "export") return library.exportBackup();
  if (message.command === "preview-import") return library.previewImport(message.text);
  if (manager.busy || manager.autoCaptureBusy) throw new Error("Another operation is in progress. Please wait.");
  manager.busy = true;
  let operation = { id: crypto.randomUUID(), command: message.command, status: "running",
    startedAt: new Date().toISOString(), total: message.targets?.length || message.ids?.length || 1, results: [] };
  const progress = async (results) => {
    operation = { ...operation, results: [...results] };
    await session.set({ operation });
    notify();
  };
  try {
    await progress([]);
    let results;
    if (["save", "save-close", "close"].includes(message.command)) {
      results = await manager.tabBatch(message.command, message.targets, message.options, progress);
    } else if (message.command === "save-topics") {
      results = await manager.topicBatch(message.targets, progress);
    } else if (message.command === "add-topic" || message.command === "edit-topic") {
      const topic = message.command === "add-topic" ? await library.saveTopic(message.title) :
        await library.editTopic(message.id, message.title);
      results = [{ id: topic.id, title: topic.title, ok: true }];
    } else if (message.command === "delete-topics") {
      await library.deleteTopics(message.ids);
      results = [...new Set(message.ids)].map((id) => ({ id, title: "Revisit topic", ok: true }));
    } else if (message.command === "capture") {
      results = await manager.captureBatch(message.targets, progress);
    } else if (message.command === "open") {
      results = await manager.openSaved(message.ids, message.destination, progress);
    } else if (message.command === "delete") {
      await library.delete(message.ids);
      results = message.ids.map((id) => ({ id, title: "Saved link", ok: true }));
    } else if (message.command === "import") {
      const summary = await library.importBackup(message.text);
      results = [{ id: "import", title: "Backup merged", ok: true, summary }];
    } else if (message.command === "rename") {
      await library.rename(message.url, message.title);
      results = [{ id: message.url, title: message.title, ok: true }];
    } else if (message.command === "add-category") {
      const category = await library.addCategory(message.name);
      results = [{ id: category.id, title: category.name, ok: true }];
    } else if (message.command === "rename-category") {
      const category = await library.renameCategory(message.id, message.name);
      results = [{ id: category.id, title: category.name, ok: true }];
    } else if (message.command === "delete-category") {
      const summary = await library.deleteCategory(message.id);
      results = [{ id: message.id, title: `Category deleted; ${summary.movedCount} links moved to Uncategorised`, ok: true }];
    } else {
      throw new Error("Unknown command.");
    }
    operation = { ...operation, status: "done", results };
    await session.set({ operation });
    notify();
    return results;
  } catch (error) {
    operation = { ...operation, status: "failed", error: error.message };
    await session.set({ operation });
    notify();
    throw error;
  } finally {
    manager.busy = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message.command) return false;
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(manager.dashboardUrl)) {
    respond({ ok: false, error: "Commands are restricted to the extension dashboard." });
    return false;
  }
  dispatch(message).then((value) => respond({ ok: true, value }),
    (error) => respond({ ok: false, error: error.message }));
  return true;
});

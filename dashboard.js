import { visibleItems, reconcileSelection, isWebUrl, groupSavedItems } from "./lib/browser.js";
import { PreviewStore } from "./lib/previews.js";
import { DEFAULT_CATEGORIES, LIMITS } from "./lib/library.js";

const $ = (id) => document.getElementById(id);
let state = { tabs: [], saved: [], topics: [], windows: [], categories: DEFAULT_CATEGORIES, operation: null, permission: false };
let view = "open";
let selected = { open: new Set(), saved: new Set(), topics: new Set() };
let items = [];
let loading = false;
let again = false;
let executing = false;
let importText = null;
let refreshTimer;
let lastOperationId = null;
let saveCategory = "work";
const preferences = { open: { query: "", windowId: "", sort: "order" }, saved: { query: "", windowId: "", categoryId: "", sort: "newest" },
  topics: { query: "", sort: "newest" } };
const previewStore = new PreviewStore();
const imageObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const image = entry.target;
    imageObserver.unobserve(image);
    previewStore.get(image.dataset.previewKey).then((record) => {
      if (!record?.screenshot) throw new Error("Cached preview is unavailable; refresh this tab's screenshot.");
      if (image.isConnected) image.src = record.screenshot.dataUrl;
    }).catch((error) => {
      if (image.isConnected) {
        const placeholder = element("div", "placeholder", "Preview unavailable");
        image.replaceWith(placeholder);
        showNotice(error.message, true);
      }
    });
  }
}, { rootMargin: "300px" });

async function command(commandName, payload = {}) {
  const result = await chrome.runtime.sendMessage({ command: commandName, ...payload });
  if (!result?.ok) throw new Error(result?.error || "Extension worker did not respond. Reload the dashboard.");
  return result.value;
}

function showNotice(text, error = false) {
  $("notice").textContent = text;
  $("notice").classList.toggle("error", error);
  $("notice").hidden = !text;
}

function errorBoundary(task) {
  return async (...args) => {
    try { await task(...args); }
    catch (error) { showNotice(error.message, true); }
  };
}

function host(url) {
  try { return new URL(url).hostname || url; }
  catch { return url; }
}

function date(value) {
  return new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function load() {
  if (loading) { again = true; return; }
  loading = true;
  try {
    state = await command("state");
    if (state.operation?.status === "running" && !executing) {
      // Worker progress is visible even after a dashboard reload.
      executing = true;
    } else if (state.operation?.status !== "running") {
      executing = false;
    }
    render();
  } finally {
    loading = false;
    if (again) { again = false; scheduleLoad(); }
  }
}

function scheduleLoad() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(errorBoundary(load), 150);
}

function render() {
  imageObserver.disconnect();
  $("open-count").textContent = state.tabs.length;
  $("saved-count").textContent = state.saved.length;
  $("topics-count").textContent = state.topics.length;
  for (const key of ["open", "saved", "topics"]) {
    $(`view-${key}`).classList.toggle("active", view === key);
    $(`view-${key}`).setAttribute("aria-pressed", String(view === key));
  }
  for (const id of ["window-filter", "capture-missing", "enable"]) $(id).hidden = view !== "open";
  for (const id of ["export", "import"]) $(id).hidden = view === "open";
  $("manage-categories").hidden = view === "topics";
  $("add-topic").hidden = view !== "topics";
  $("topics-help").hidden = view !== "topics";
  $("search").placeholder = view === "topics" ? "Find a topic..." : "Find a title or URL...";
  $("search").setAttribute("aria-label", view === "topics" ? "Search revisit topics" : "Search tabs and links");
  $("category-filter").hidden = view !== "saved";
  if (!state.categories.some((category) => category.id === saveCategory)) saveCategory = "uncategorised";
  $("save-category").replaceChildren(...state.categories.map((category) => new Option(category.name, category.id)),
    new Option("Add category", "__add"));
  $("save-category").value = saveCategory;
  if (!state.categories.some((category) => category.id === preferences.saved.categoryId)) preferences.saved.categoryId = "";
  $("category-filter").replaceChildren(new Option("All categories", ""),
    ...state.categories.map((category) => new Option(category.name, category.id)));
  $("category-filter").value = preferences.saved.categoryId;
  $("enable").textContent = state.permission ? "Screenshot access on" : "Enable screenshots";
  // In Safari, site access is managed only in Safari Settings.
  if (location.protocol === "safari-web-extension:") $("enable").hidden = true;
  $("permission-help").hidden = view !== "open" || state.permission;
  const previousWindow = preferences.open.windowId;
  $("window-filter").replaceChildren(new Option("All windows", ""));
  for (const win of state.windows) $("window-filter").add(new Option(win.label, String(win.id)));
  if (state.windows.some((win) => String(win.id) === previousWindow)) $("window-filter").value = previousWindow;
  else preferences.open.windowId = "";
  const visible = visibleItems(view === "open" ? state.tabs : view === "saved" ? state.saved : state.topics, preferences[view]);
  const groups = view === "saved" ? groupSavedItems(visible, state.categories) : [];
  items = view === "saved" ? groups.flatMap((group) => group.items) : visible;
  selected[view] = reconcileSelection(selected[view], items);
  $("result-count").textContent = `${items.length} ${view === "open" ? "tabs" : view === "saved" ? "saved links" : "topics"}${preferences[view].query ? " matching" : ""}`;
  $("grid").hidden = view !== "open";
  $("saved-groups").hidden = view !== "saved";
  $("topic-list").hidden = view !== "topics";
  $("grid").replaceChildren(...(view === "open" ? items.map(card) : []));
  $("saved-groups").replaceChildren(...groups.map(savedCategory));
  $("topic-list").replaceChildren(...(view === "topics" ? items.map(topicRow) : []));
  $("empty").hidden = items.length > 0;
  $("empty-title").textContent = preferences[view].query ? "Nothing matches, yet." :
    view === "topics" ? "Something to revisit." : view === "saved" ? "Keep a little for later." : "Room to breathe.";
  $("empty-text").textContent = preferences[view].query ? view === "topics" ? "Try another topic name." : "Try another title or URL." :
    view === "topics" ? "Select open tabs and choose Save topics, or add a topic here. Titles only, no links or images." :
      view === "saved" ? "Select open tabs and save the ones worth coming back to." : "Your open tabs will appear here. Other profiles and InPrivate are not included.";
  renderSelection();
  renderOperation();
}

function savedCategory(group, index) {
  const section = element("section", "saved-category");
  section.dataset.categoryId = group.id;
  const heading = element("h2", "", group.name);
  heading.id = `saved-category-heading-${index}`;
  section.setAttribute("aria-labelledby", heading.id);
  const header = element("div", "category-heading");
  header.append(heading, element("span", "category-count",
    `${group.items.length} saved ${group.items.length === 1 ? "link" : "links"}`));
  const grid = element("div", "grid");
  grid.append(...group.items.map(card));
  section.append(header, grid);
  return section;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) throw new Error("Could not copy to the clipboard.");
  }
}

function topicRow(topic) {
  const row = element("li", `topic-row${selected.topics.has(topic.id) ? " selected" : ""}`);
  row.dataset.id = topic.id;
  const label = element("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selected.topics.has(topic.id);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selected.topics.add(topic.id);
    else selected.topics.delete(topic.id);
    row.classList.toggle("selected", checkbox.checked);
    renderSelection();
  });
  label.append(checkbox, element("span", "topic-title", topic.title));
  const edit = element("button", "", "Edit");
  edit.dataset.action = "edit-topic";
  edit.setAttribute("aria-label", `Edit topic ${topic.title}`);
  edit.addEventListener("click", errorBoundary(() => editTopic(topic)));
  const copy = element("button", "", "Copy");
  copy.dataset.action = "copy-topic";
  copy.setAttribute("aria-label", `Copy topic ${topic.title}`);
  copy.addEventListener("click", errorBoundary(async () => {
    await copyText(topic.title);
    showNotice("Topic copied.");
  }));
  row.append(label, copy, edit);
  return row;
}

function card(item) {
  const article = element("article", `card${selected[view].has(item.id) ? " selected" : ""}`);
  article.dataset.id = item.id;
  const preview = element("div", "preview");
  const checkboxLabel = element("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = selected[view].has(item.id);
  checkbox.setAttribute("aria-label", `Select ${item.title}`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selected[view].add(item.id);
    else selected[view].delete(item.id);
    article.classList.toggle("selected", checkbox.checked);
    renderSelection();
  });
  checkboxLabel.append(checkbox);
  preview.append(checkboxLabel);
  if (item.screenshot) {
    const image = document.createElement("img");
    if (item.screenshot.dataUrl) image.src = item.screenshot.dataUrl;
    else {
      image.dataset.previewKey = item.screenshot.previewKey;
      imageObserver.observe(image);
    }
    image.alt = `Saved viewport preview of ${item.title}`;
    image.loading = "lazy";
    image.decoding = "async";
    preview.append(image);
  } else {
    const placeholder = element("div", "placeholder");
    placeholder.append(element("span", "placeholder-symbol", "▧"),
      element("span", "", view === "saved" ? "No saved screenshot" : !state.permission && isWebUrl(item.url) ? "Screenshot access off" : item.captureStatus));
    preview.append(placeholder);
  }
  if (item.pinned) preview.append(element("span", "badge", "Pinned"));
  if (!isWebUrl(item.url)) preview.append(element("span", "badge", "Unsupported URL"));
  const body = element("div", "card-body");
  const title = element("h3", "card-title", item.title);
  title.title = item.title;
  const domain = element("div", "card-domain", host(item.url));
  domain.title = item.url;
  if (view === "saved" && isWebUrl(item.url)) {
    // A new tab beside the dashboard, in this window; never a new window.
    const visit = errorBoundary(async (event) => {
      event.preventDefault();
      const current = await chrome.windows.getCurrent();
      await chrome.tabs.create({ windowId: current.id, url: item.url, active: true });
    });
    const link = element("a", "", item.title);
    link.href = item.url;
    link.addEventListener("click", visit);
    title.replaceChildren(link);
    preview.classList.add("openable");
    preview.addEventListener("click", (event) => {
      if (!event.target.closest("label")) visit(event);
    });
  }
  const meta = element("div", "card-meta");
  const controls = element("div", "card-controls");
  const rename = element("button", "", "Rename");
  rename.dataset.action = "rename";
  rename.disabled = executing;
  rename.setAttribute("aria-label", `Rename ${item.title}`);
  rename.addEventListener("click", errorBoundary(async () => {
    const label = element("label", "", "Display name");
    const input = document.createElement("input");
    input.id = "link-name";
    input.type = "text";
    input.maxLength = 4096;
    input.required = true;
    input.value = item.title;
    label.htmlFor = input.id;
    if (!await confirmDialog({ title: "Give this link a name",
      description: "This name is used for the exact URL in Open tabs and Saved links. It does not change the website's title.",
      label: "Save name", content: [label, input] })) return;
    await execute("rename", { url: item.url, title: input.value.trim() });
  }));
  controls.append(rename);
  const caption = view === "open" ? `Window ${state.windows.findIndex((win) => win.id === item.windowId) + 1}` : `Saved ${date(item.lastSavedAt)}`;
  const info = element("span", "", caption);
  info.title = item.screenshot ? `Captured ${date(item.screenshot.capturedAt)} · historical preview` : caption;
  meta.append(info);
  if (view === "open") {
    const focus = element("button", "", "Visit ↗");
    focus.setAttribute("aria-label", `Visit ${item.title}`);
    focus.addEventListener("click", errorBoundary(async () => {
      const tab = await chrome.tabs.get(item.id);
      if (tab.url !== item.url) throw new Error("Tab changed. Refresh the dashboard.");
      await chrome.tabs.update(item.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
    }));
    controls.append(focus);
  } else if (item.screenshot) {
    meta.append(element("span", "", `Preview ${date(item.screenshot.capturedAt)}`));
  }
  meta.append(controls);
  body.append(title, domain);
  if (view === "saved") {
    body.append(element("div", "category-note",
      state.categories.find((category) => category.id === item.categoryId)?.name || "Uncategorised"));
  }
  if (view === "open" && item.screenshot) {
    const note = element("div", "capture-note",
      `Preview ${date(item.screenshot.capturedAt)}${item.captureStatus !== "Captured" ? ` · ${item.captureStatus}` : ""}`);
    note.title = item.captureError || "Last successful capture. Refreshing a preview does not remove it if capture fails.";
    body.append(note);
  }
  body.append(meta);
  article.append(preview, body);
  return article;
}

function renderSelection() {
  const count = selected[view].size;
  $("selection-bar").hidden = count === 0;
  $("selected-count").textContent = `${count} selected`;
  $("select-all").checked = items.length > 0 && count === items.length;
  $("select-all").indeterminate = count > 0 && count < items.length;
  for (const id of ["save-category", "save", "save-close", "save-topics", "close", "refresh"]) $(id).hidden = view !== "open";
  for (const id of ["open", "delete"]) $(id).hidden = view !== "saved";
  $("delete-topics").hidden = view !== "topics";
  for (const id of ["save-category", "manage-categories", "save", "save-close", "save-topics", "add-topic", "delete-topics", "close", "refresh", "open", "delete", "import", "capture-missing"]) $(id).disabled = executing;
  for (const button of document.querySelectorAll('[data-action="rename"], [data-action="edit-topic"]')) button.disabled = executing;
}

function renderOperation() {
  const operation = state.operation;
  $("operation").hidden = !operation;
  $("operation").classList.toggle("error", operation?.status === "failed" || operation?.status === "interrupted");
  if (!operation) return;
  $("operation").replaceChildren();
  const results = operation.results || [];
  const failures = results.filter((result) => !result.ok);
  if (operation.status === "running") {
    $("operation").append(element("strong", "", `${operation.command}: ${results.length} / ${operation.total}`));
    if (operation.command === "capture") {
      const cancel = element("button", "", "Cancel capture");
      cancel.addEventListener("click", errorBoundary(() => command("cancel")));
      $("operation").append(cancel);
    }
  } else {
    const text = operation.status === "done" ?
      `${operation.command}: ${results.filter((result) => result.ok).length} succeeded${failures.length ? `, ${failures.length} need attention` : ""}.` :
      operation.error || "Operation interrupted.";
    $("operation").append(element("strong", "", text));
    const dismiss = element("button", "quiet", "Dismiss");
    dismiss.addEventListener("click", errorBoundary(async () => {
      await command("dismiss");
      await load();
    }));
    $("operation").append(dismiss);
    if (lastOperationId !== operation.id) {
      lastOperationId = operation.id;
      selected[view] = reconcileSelection(selected[view], items);
    }
  }
  if (failures.length) {
    const details = element("details");
    details.append(element("summary", "", "View skipped or failed items"));
    const list = element("ul");
    for (const failure of failures) list.append(element("li", "", `${failure.title}: ${failure.error}`));
    details.append(list);
    $("operation").append(details);
  }
}

function setView(next) {
  view = next;
  $("search").value = preferences[view].query;
  $("sort").replaceChildren();
  for (const [label, value] of view === "open" ? [["Window & tab order", "order"], ["Title", "title"]] :
    view === "topics" ? [["Recently updated", "newest"], ["Oldest updated", "oldest"], ["Topic name", "title"]] :
      [["Newest saved", "newest"], ["Oldest saved", "oldest"], ["Title", "title"]]) {
    $("sort").add(new Option(label, value));
  }
  $("sort").value = preferences[view].sort;
  render();
}

$("cancel-dialog").addEventListener("click", () => $("dialog").close("cancel"));

async function confirmDialog({ title, description, label = "Confirm", content = [] }) {
  $("dialog-title").textContent = title;
  $("dialog-description").textContent = description;
  $("confirm").textContent = label;
  $("dialog-content").replaceChildren(...content);
  const previous = document.activeElement;
  $("dialog").returnValue = "";
  $("dialog").showModal();
  const result = await new Promise((resolve) => {
    $("dialog").addEventListener("close", () => resolve($("dialog").returnValue === "confirm"), { once: true });
  });
  previous?.focus();
  return result;
}

function chosen() { return items.filter((item) => selected[view].has(item.id)); }

async function execute(name, payload) {
  if (executing) throw new Error("An operation is already in progress.");
  executing = true;
  renderSelection();
  showNotice("");
  try {
    const result = await command(name, payload);
    await load();
    return result;
  } finally {
    executing = false;
    renderSelection();
  }
}

async function act(name) {
  const targets = chosen();
  if (!targets.length) return;
  if (name === "save-topics") {
    await execute(name, { targets });
    return;
  }
  if (name === "delete-topics") {
    if (await confirmDialog({ title: `Delete ${targets.length} revisit topics?`,
      description: "This removes only the selected topic names. Saved links and browser tabs stay untouched.",
      label: "Delete topics" })) await execute(name, { ids: targets.map((topic) => topic.id) });
    return;
  }
  const categoryId = saveCategory;
  let options = { categoryId };
  if (["close", "save-close", "delete"].includes(name)) {
    const controls = [];
    const override = document.createElement("input");
    override.type = "checkbox";
    override.id = "override-pinned";
    if (targets.some((tab) => tab.pinned)) {
      const label = element("label");
      label.append(override, document.createTextNode("Also close pinned tabs (normally protected)"));
      controls.push(label);
    }
    let warning = "";
    if (name !== "delete") {
      const actual = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
      const targetIds = new Set(targets.map((tab) => tab.id));
      if (actual.some((win) => win.tabs.length && win.tabs.every((tab) => targetIds.has(tab.id)))) {
        warning = " This selection contains every tab in a window; closing them may close that window.";
      }
    }
    const accepted = await confirmDialog({
      title: `${name === "delete" ? "Delete" : name === "save-close" ? "Save & close" : "Close"} ${targets.length} ${name === "delete" ? "saved links" : "tabs"}?`,
      description: (name === "delete" ? "This removes links and previews from your library, not your browser tabs." :
        name === "save-close" ? "Only successfully saved tabs will close. Missing screenshots do not prevent saving." :
        "These tabs will close without being saved. Unsaved work may be lost.") + warning,
      label: name === "delete" ? "Delete links" : name === "save-close" ? "Save & close" : "Close tabs",
      content: controls
    });
    if (!accepted) return;
    options = { overridePinned: override.checked, categoryId };
  }
  await execute(name, { targets, ids: targets.map((item) => item.id), options });
}

async function editTopic(topic = null) {
  const label = element("label", "", "Topic name");
  const input = document.createElement("input");
  input.id = "topic-name";
  input.type = "text";
  input.maxLength = LIMITS.maxTitleLength;
  input.required = true;
  input.value = topic?.title || "";
  label.htmlFor = input.id;
  input.addEventListener("input", () => {
    const name = input.value.trim().normalize("NFC").toLowerCase();
    input.setCustomValidity(!name ? "Enter a nonempty topic name." :
      /[\u0000-\u001f\u007f]/.test(name) ? "Control characters are not allowed." :
      topic && state.topics.some((item) => item.id !== topic.id &&
        item.title.normalize("NFC").toLowerCase() === name) ? "This topic already exists." : "");
  });
  if (!await confirmDialog({ title: topic ? "Edit revisit topic" : "Add revisit topic",
    description: "Keep just the topic name to explore later. No URL or screenshot is attached. Repeated names are kept once.",
    label: topic ? "Save topic" : "Add topic", content: [label, input] })) return;
  await execute(topic ? "edit-topic" : "add-topic", { id: topic?.id, title: input.value });
}

async function editCategory(category = null) {
  const label = element("label", "", "Category name");
  const input = document.createElement("input");
  input.id = "category-name";
  input.type = "text";
  input.maxLength = LIMITS.maxCategoryNameLength;
  input.required = true;
  input.value = category?.name || "";
  label.htmlFor = input.id;
  input.addEventListener("input", () => {
    const name = input.value.trim().normalize("NFC").toLowerCase();
    input.setCustomValidity(!name ? "Enter a nonempty category name." :
      /[\u0000-\u001f\u007f]/.test(name) ? "Control characters are not allowed." :
      name === "add category" || state.categories.some((item) =>
        item.id !== category?.id && item.name.normalize("NFC").toLowerCase() === name) ?
        "A category with this name already exists or the name is reserved." : "");
  });
  if (!await confirmDialog({ title: category ? "Edit category" : "Add category",
    description: "Use a unique name (up to 80 characters). Work, Personal, Uncategorised, and Add category are reserved.",
    label: category ? "Save category" : "Add category", content: [label, input] })) return null;
  const result = await execute(category ? "rename-category" : "add-category",
    { id: category?.id, name: input.value.trim() });
  return result[0].id;
}

$("save-category").addEventListener("change", errorBoundary(async () => {
  const next = $("save-category").value;
  $("save-category").value = saveCategory;
  if (next === "__add") {
    const added = await editCategory();
    if (!added) return;
    saveCategory = added;
  } else saveCategory = next;
  await chrome.storage.local.set({ saveCategory });
  render();
}));
$("category-filter").addEventListener("change", () => {
  preferences.saved.categoryId = $("category-filter").value;
  render();
});
$("manage-categories").addEventListener("click", errorBoundary(async () => {
  const chooser = document.createElement("select");
  chooser.id = "managed-category";
  chooser.setAttribute("aria-label", "Custom category");
  const custom = state.categories.filter((category) => !DEFAULT_CATEGORIES.some((item) => item.id === category.id));
  for (const category of custom) chooser.add(new Option(category.name, category.id));
  chooser.add(new Option("Add category", "__add"));
  const action = document.createElement("select");
  action.id = "category-action";
  action.setAttribute("aria-label", "Category action");
  action.add(new Option("Edit name", "edit"));
  action.add(new Option("Delete category", "delete"));
  action.hidden = !custom.length;
  chooser.addEventListener("change", () => { action.hidden = chooser.value === "__add"; });
  if (!await confirmDialog({ title: "Manage custom categories",
    description: "Work, Personal, and Uncategorised are permanent. Deleting a custom category moves its saved links to Uncategorised; it does not delete links or close tabs.",
    label: "Continue", content: [chooser, action] })) return;
  if (chooser.value === "__add") { await editCategory(); return; }
  const category = custom.find((item) => item.id === chooser.value);
  if (action.value === "edit") { await editCategory(category); return; }
  const count = state.saved.filter((record) => record.categoryId === category.id).length;
  if (!await confirmDialog({ title: `Delete "${category.name}"?`,
    description: `${count} saved links will move to Uncategorised. Links and screenshots will be kept. This cannot be undone.`,
    label: "Delete category" })) return;
  await execute("delete-category", { id: category.id });
}));

async function capture(missing = false) {
  if (executing) throw new Error("Wait for the current operation.");
  const targets = (missing ? items.filter((item) => !item.screenshot) : chosen()).filter((item) => isWebUrl(item.url));
  if (!targets.length) { showNotice("No eligible HTTP/HTTPS tabs need capture."); return; }
  if (!state.permission) { showNotice("Enable screenshots first. Inventory and saved links work without this access.", true); return; }
  if (!await confirmDialog({
    title: `Capture ${targets.length} previews?`,
    description: "This briefly activates each tab and may wake sleeping pages. Your original focus will be restored unless you change tabs or windows yourself. You can cancel at any time.",
    label: "Start capture"
  })) return;
  await execute("capture", { targets });
}

$("view-open").addEventListener("click", () => setView("open"));
$("view-saved").addEventListener("click", () => setView("saved"));
$("view-topics").addEventListener("click", () => setView("topics"));
$("add-topic").addEventListener("click", errorBoundary(() => editTopic()));
$("search").addEventListener("input", () => { preferences[view].query = $("search").value; render(); });
$("window-filter").addEventListener("change", () => { preferences.open.windowId = $("window-filter").value; render(); });
$("sort").addEventListener("change", () => {
  preferences[view].sort = $("sort").value;
  chrome.storage.local.set({ preferences }).catch((error) => showNotice(error.message, true));
  render();
});
$("select-all").addEventListener("change", () => {
  selected[view] = $("select-all").checked ? new Set(items.map((item) => item.id)) : new Set();
  render();
});
$("clear").addEventListener("click", () => { selected[view].clear(); render(); });
for (const id of ["save", "save-close", "save-topics", "close", "delete", "delete-topics"]) $(id).addEventListener("click", errorBoundary(() => act(id)));
$("refresh").addEventListener("click", errorBoundary(() => capture(false)));
$("capture-missing").addEventListener("click", errorBoundary(() => capture(true)));
$("enable").addEventListener("click", errorBoundary(async () => {
  if (state.permission) {
    if (await confirmDialog({ title: "Turn off screenshot access?", description: "Saved previews stay in your local library. New previews will not be captured.", label: "Turn off" })) {
      await chrome.permissions.remove({ origins: ["<all_urls>"] });
    }
  } else {
    // The permission API must be called directly from the user gesture.
    const granted = await chrome.permissions.request({ origins: ["<all_urls>"] });
    showNotice(granted ? "Screenshot access enabled. Visit tabs normally or use Capture Missing." :
      "Screenshot access was not granted. You can still save, close, and reopen links.", !granted);
  }
  await load();
}));
$("open").addEventListener("click", errorBoundary(async () => {
  const targets = chosen();
  const latest = await command("state");
  const chooser = document.createElement("select");
  chooser.id = "destination";
  chooser.setAttribute("aria-label", "Destination window");
  const current = await chrome.windows.getCurrent();
  for (const win of latest.windows) {
    const here = win.id === current.id;
    chooser.add(new Option(here ? `This window (${win.label})` : win.label, String(win.id), here, here),
      here ? 0 : undefined);
  }
  chooser.add(new Option("New window", "new"));
  if (!await confirmDialog({ title: `Open ${targets.length} links?`,
    description: "Choose a window. Links remain saved; existing open URLs will not be deduplicated.",
    label: "Open links", content: [chooser] })) return;
  await execute("open", { ids: targets.map((item) => item.id), destination: chooser.value });
}));
$("export").addEventListener("click", errorBoundary(async () => {
  if (!await confirmDialog({ title: "Export your library?", description: "The backup includes all saved links, screenshots, categories and revisit topics, which may contain sensitive information. Store it somewhere private. It is not encrypted.", label: "Export backup" })) return;
  const backup = await command("export");
  const blob = new Blob([typeof backup === "string" ? backup : JSON.stringify(backup)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = `tabcove-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  showNotice("Backup downloaded. It contains saved links, screenshots, categories and revisit topics.");
}));
$("import").addEventListener("click", () => { $("file").value = ""; $("file").click(); });
$("file").addEventListener("change", errorBoundary(async () => {
  const file = $("file").files[0];
  if (!file) return;
  if (file.size > 48 * 1024 * 1024) throw new Error("Backup exceeds the 48 MiB file limit.");
  importText = await file.text();
  const preview = await command("preview-import", { text: importText });
  if (!await confirmDialog({ title: "Merge this backup?",
    description: `${preview.total} links: ${preview.newCount} new, ${preview.overlapCount} overlapping, ${preview.unsupportedCount} unsupported URLs.${preview.categoryCount !== undefined ? ` ${preview.categoryCount} custom categories (${preview.newCategoryCount} new); matching names merge.` : " Legacy links use Uncategorised."}${preview.topicCount !== undefined ? ` ${preview.topicCount} topics (${preview.newTopicCount} new); matching names merge.` : " Legacy backups leave revisit topics untouched."} Existing unrelated links stay untouched. Invalid backups are rejected before changes.`,
    label: "Merge backup" })) { importText = null; return; }
  await execute("import", { text: importText });
  importText = null;
}));

chrome.runtime.onMessage.addListener((message) => { if (message.event === "changed") scheduleLoad(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleLoad(); });
setInterval(() => { if (executing) scheduleLoad(); }, 1500);
await errorBoundary(async () => {
  const stored = await chrome.storage.local.get("preferences");
  if (stored.preferences) {
    for (const key of ["open", "saved", "topics"]) {
      if (stored.preferences[key]?.sort) preferences[key].sort = stored.preferences[key].sort;
    }
  }
  const categoryPreference = await chrome.storage.local.get("saveCategory");
  if (typeof categoryPreference.saveCategory === "string") saveCategory = categoryPreference.saveCategory;
  await load();
  setView("open");
})();

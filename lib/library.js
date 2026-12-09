export const BACKUP_FORMAT = "tabcove";
// Backups made before the 2026-12-10 rename use the old format name; still accepted on import.
const BACKUP_FORMATS = [BACKUP_FORMAT, "edge-tab-manager"];

export const LIMITS = Object.freeze({
  maxRecords: 10_000,
  maxImageBytes: 500 * 1024,
  maxTotalImageBytes: 25 * 1024 * 1024,
  maxBackupBytes: 48 * 1024 * 1024,
  maxUrlLength: 8192,
  maxTitleLength: 4096,
  maxIdLength: 256,
  maxImageDimension: 4096,
  maxCategories: 100,
  maxCategoryNameLength: 80,
  maxTopics: 10_000,
  maxTopicBytes: 5 * 1024 * 1024,
});

export const DEFAULT_CATEGORIES = Object.freeze([
  Object.freeze({ id: "work", name: "Work" }),
  Object.freeze({ id: "personal", name: "Personal" }),
  Object.freeze({ id: "uncategorised", name: "Uncategorised" }),
]);

function categoryName(value) {
  string(value, "Category name", LIMITS.maxCategoryNameLength);
  const name = value.trim().normalize("NFC");
  if (!name || /[\u0000-\u001f\u007f]/.test(name)) invalid("Category name must not be blank or contain control characters.");
  return name;
}

function nameKey(name) { return name.normalize("NFC").toLowerCase(); }

function topicTitle(value) {
  string(value, "Topic name", LIMITS.maxTitleLength);
  const title = value.trim().normalize("NFC");
  if (!title || /[\u0000-\u001f\u007f]/.test(title)) invalid("Topic name must not be blank or contain control characters.");
  return title;
}

function checkTopics(values) {
  if (!Array.isArray(values) || values.length > LIMITS.maxTopics) {
    invalid(`Revisit Topics must be an array of at most ${LIMITS.maxTopics} topics.`);
  }
  const ids = new Set();
  const titles = new Set();
  const checked = values.map((value) => {
    object(value, "Topic");
    if (Object.keys(value).some((key) => !["id", "title", "createdAt", "updatedAt"].includes(key))) {
      invalid("Topics contain only an ID, title and dates; URLs, screenshots and other fields are not allowed.");
    }
    const id = string(value.id, "Topic ID", LIMITS.maxIdLength);
    const title = topicTitle(value.title);
    if (ids.has(id) || titles.has(nameKey(title))) invalid("Topic IDs and names must be unique.");
    ids.add(id);
    titles.add(nameKey(title));
    const createdAt = timestamp(value.createdAt, "Topic.createdAt");
    const updatedAt = timestamp(value.updatedAt, "Topic.updatedAt");
    if (createdAt > updatedAt) invalid("Topic.createdAt must not be after updatedAt.");
    return { id, title, createdAt, updatedAt };
  });
  if (new TextEncoder().encode(JSON.stringify(checked)).byteLength > LIMITS.maxTopicBytes) {
    invalid("Revisit Topics exceeds its 5 MiB storage limit; existing topics were not changed.");
  }
  return checked;
}

export function mergeTopics(existing, incoming) {
  const current = checkTopics(existing);
  const additions = checkTopics(incoming);
  const used = new Set(current.map((topic) => topic.id));
  const byName = new Map(current.map((topic) => [nameKey(topic.title), topic]));
  for (const topic of additions) {
    const key = nameKey(topic.title);
    const old = byName.get(key);
    byName.set(key, old ? {
      ...old, title: topic.updatedAt > old.updatedAt ? topic.title : old.title,
      createdAt: topic.createdAt < old.createdAt ? topic.createdAt : old.createdAt,
      updatedAt: topic.updatedAt > old.updatedAt ? topic.updatedAt : old.updatedAt
    } : { ...topic, id: newId(used) });
  }
  return checkTopics([...byName.values()]);
}

function checkCategories(values) {
  if (!Array.isArray(values) || values.length > LIMITS.maxCategories) {
    invalid(`Custom categories must be an array of at most ${LIMITS.maxCategories} categories.`);
  }
  const ids = new Set(DEFAULT_CATEGORIES.map((category) => category.id));
  const names = new Set(DEFAULT_CATEGORIES.map((category) => nameKey(category.name)));
  names.add("add category");
  return values.map((value) => {
    object(value, "Category");
    const id = string(value.id, "Category ID", LIMITS.maxIdLength);
    const name = categoryName(value.name);
    if (ids.has(id) || names.has(nameKey(name))) invalid("Category names and IDs must be unique; default names are reserved.");
    ids.add(id);
    names.add(nameKey(name));
    return { id, name };
  });
}

function checkAssignments(values, categories) {
  const ids = new Set([...DEFAULT_CATEGORIES, ...categories].map((category) => category.id));
  for (const record of values) {
    if (!ids.has(record.categoryId ?? "uncategorised")) invalid("Saved link refers to a category that no longer exists.");
  }
}

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

function invalid(message) {
  throw new ValidationError(message);
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid(`${label} must be an object.`);
  }
}

function string(value, label, max, allowEmpty = false) {
  if (typeof value !== "string" || (!allowEmpty && !value.length) || value.length > max) {
    invalid(`${label} must be ${allowEmpty ? "a" : "a nonempty"} string of at most ${max} characters.`);
  }
  return value;
}

function timestamp(value, label) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    invalid(`${label} must be an ISO UTC timestamp.`);
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) invalid(`${label} is not a valid timestamp.`);
  const normalized = new Date(milliseconds).toISOString();
  const expected = value.includes(".") ? value.replace(/\.(\d+)Z$/, (_, fraction) => `.${fraction.padEnd(3, "0")}Z`) :
    value.replace(/Z$/, ".000Z");
  if (normalized !== expected) invalid(`${label} is not a valid calendar date.`);
  return normalized;
}

function validUrl(value, label, httpOnly = false) {
  string(value, label, LIMITS.maxUrlLength);
  if (value.trim() !== value || /[\u0000-\u0020\u007f\\]/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) {
    invalid(`${label} contains whitespace, control characters, backslashes, or invalid URL escapes.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    invalid(`${label} is not a syntactically valid absolute URL.`);
  }
  if (["javascript:", "data:", "vbscript:"].includes(parsed.protocol)) {
    invalid(`${label} uses the unsafe ${parsed.protocol} scheme.`);
  }
  const supported = parsed.protocol === "https:" || parsed.protocol === "http:";
  if (supported && !/^https?:\/\//i.test(value)) {
    invalid(`${label} must use an explicit HTTP/HTTPS authority (://).`);
  }
  if (httpOnly && !supported) invalid(`${label} must use HTTP or HTTPS to be saved.`);
  return supported;
}

function image(value, url, label) {
  object(value, label);
  const capturedAt = timestamp(value.capturedAt, `${label}.capturedAt`);
  validUrl(value.url, `${label}.url`);
  if (value.url !== url) invalid(`${label}.url must exactly match its record URL.`);
  for (const dimension of ["width", "height"]) {
    if (!Number.isInteger(value[dimension]) || value[dimension] < 1 ||
        value[dimension] > LIMITS.maxImageDimension) {
      invalid(`${label}.${dimension} must be an integer from 1 to ${LIMITS.maxImageDimension}.`);
    }
  }
  if (typeof value.dataUrl !== "string" ||
      value.dataUrl.length > Math.ceil(LIMITS.maxImageBytes / 3) * 4 + 32) {
    invalid(`${label}.dataUrl exceeds the ${LIMITS.maxImageBytes}-byte image limit or is not a string.`);
  }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.dataUrl);
  if (!match || match[2].length % 4 !== 0) {
    invalid(`${label}.dataUrl must be a valid base64 JPEG, PNG, or WebP image.`);
  }
  const [, mime, encoded] = match;
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const bytes = encoded.length / 4 * 3 - padding;
  if (bytes > LIMITS.maxImageBytes) invalid(`${label} exceeds the ${LIMITS.maxImageBytes}-byte image limit.`);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const last = alphabet.indexOf(encoded[encoded.length - padding - 1]);
  if ((padding === 2 && (last & 15)) || (padding === 1 && (last & 3))) {
    invalid(`${label}.dataUrl has noncanonical base64 padding.`);
  }
  // Inspect only the header/footer, not a second complete decoded copy of every image.
  const header = atob(encoded.slice(0, Math.min(encoded.length, 48)));
  const footer = atob(encoded.slice(-16));
  let signature = false;
  if (mime === "png") {
    signature = bytes >= 33 && header.startsWith("\x89PNG\r\n\x1a\n") &&
      header.slice(12, 16) === "IHDR";
  } else if (mime === "jpeg") {
    signature = bytes >= 4 && header.startsWith("\xff\xd8\xff") && footer.endsWith("\xff\xd9");
  } else {
    const declaredSize = header.length >= 8 ?
      (header.charCodeAt(4) | header.charCodeAt(5) << 8 | header.charCodeAt(6) << 16 |
        header.charCodeAt(7) << 24) >>> 0 : 0;
    signature = bytes >= 20 && header.startsWith("RIFF") && header.slice(8, 12) === "WEBP" &&
      ["VP8 ", "VP8L", "VP8X"].includes(header.slice(12, 16)) && declaredSize + 8 === bytes;
  }
  if (!signature) invalid(`${label}.dataUrl does not match its declared image signature.`);
  return {
    screenshot: { dataUrl: value.dataUrl, capturedAt, url: value.url, width: value.width, height: value.height },
    bytes,
  };
}

function records(values, label) {
  if (!Array.isArray(values) || values.length > LIMITS.maxRecords) {
    invalid(`${label} must be an array of at most ${LIMITS.maxRecords} records.`);
  }
  let totalBytes = 0;
  const urls = new Set();
  const result = values.map((value, index) => {
    const name = `${label}[${index}]`;
    object(value, name);
    const id = string(value.id, `${name}.id`, LIMITS.maxIdLength);
    validUrl(value.url, `${name}.url`);
    if (urls.has(value.url)) invalid(`${name}.url duplicates another exact URL.`);
    urls.add(value.url);
    const title = string(value.title, `${name}.title`, LIMITS.maxTitleLength, true);
    const categoryId = value.categoryId === undefined ? "uncategorised" :
      string(value.categoryId, `${name}.categoryId`, LIMITS.maxIdLength);
    const customTitle = value.customTitle === undefined ? null :
      string(value.customTitle, `${name}.customTitle`, LIMITS.maxTitleLength);
    if (customTitle !== null && (customTitle.trim() !== customTitle || customTitle !== title)) {
      invalid(`${name}.customTitle must be a trimmed name matching its title.`);
    }
    const firstSavedAt = timestamp(value.firstSavedAt, `${name}.firstSavedAt`);
    const lastSavedAt = timestamp(value.lastSavedAt, `${name}.lastSavedAt`);
    if (firstSavedAt > lastSavedAt) invalid(`${name}.firstSavedAt must not be after lastSavedAt.`);
    if (!Object.hasOwn(value, "screenshot")) invalid(`${name}.screenshot is required (use null when absent).`);
    let screenshot = null;
    if (value.screenshot !== null) {
      const checked = image(value.screenshot, value.url, `${name}.screenshot`);
      screenshot = checked.screenshot;
      totalBytes += checked.bytes;
      if (totalBytes > LIMITS.maxTotalImageBytes) {
        invalid(`${label} exceeds the ${LIMITS.maxTotalImageBytes}-byte total image budget.`);
      }
    }
    return { id, url: value.url, title, categoryId, firstSavedAt, lastSavedAt, screenshot,
      ...(customTitle !== null ? { customTitle } : {}) };
  });
  return result;
}

export function validateBackup(input) {
  let value = input;
  if (typeof input === "string") {
    if (input.length > LIMITS.maxBackupBytes ||
        new TextEncoder().encode(input).byteLength > LIMITS.maxBackupBytes) {
      invalid(`Backup exceeds the ${LIMITS.maxBackupBytes}-byte file limit.`);
    }
    try {
      value = JSON.parse(input);
    } catch {
      invalid("Backup is not valid JSON.");
    }
  }
  object(value, "Backup");
  if (!BACKUP_FORMATS.includes(value.format)) invalid("Backup format must be tabcove (or the older edge-tab-manager).");
  if (![1, 2, 3].includes(value.version)) invalid("Unsupported backup version; expected version 1, 2 or 3.");
  const categories = value.version >= 2 ? checkCategories(value.categories) : [];
  if (value.version >= 2 && Array.isArray(value.records) &&
      value.records.some((record) => !record || record.categoryId === undefined)) {
    invalid("Version 2/3 backup records require a categoryId.");
  }
  const checked = records(value.records, "Backup.records");
  if (value.version === 1) for (const record of checked) record.categoryId = "uncategorised";
  checkAssignments(checked, categories);
  return {
    format: BACKUP_FORMAT,
    version: value.version,
    exportedAt: timestamp(value.exportedAt, "Backup.exportedAt"),
    records: checked,
    ...(value.version >= 2 ? { categories } : {}),
    ...(value.version === 3 ? { topics: checkTopics(value.topics) } : {}),
  };
}

function newId(used) {
  let id;
  do {
    id = globalThis.crypto?.randomUUID?.() ??
      `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  } while (used.has(id));
  used.add(id);
  return id;
}

function latestImage(existing, incoming) {
  return incoming && (!existing || incoming.capturedAt > existing.capturedAt) ? incoming : existing;
}

async function validateDecodedImages(values) {
  if (typeof globalThis.createImageBitmap !== "function") return;
  for (const { url, screenshot } of values) {
    if (!screenshot) continue;
    const [prefix, encoded] = screenshot.dataUrl.split(",");
    const decoded = atob(encoded);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
    const blob = new Blob([bytes], { type: prefix.slice(5, prefix.indexOf(";")) });
    let bitmap;
    try {
      bitmap = await globalThis.createImageBitmap(blob);
    } catch (error) {
      invalid(`Screenshot for ${url} cannot be decoded as a valid image: ${error?.message ?? String(error)}.`);
    }
    try {
      if (bitmap.width !== screenshot.width || bitmap.height !== screenshot.height ||
          bitmap.width < 1 || bitmap.height < 1 || bitmap.width > LIMITS.maxImageDimension ||
          bitmap.height > LIMITS.maxImageDimension) {
        invalid(`Screenshot for ${url} has decoded dimensions that do not match its declared dimensions or exceed the image limit.`);
      }
    } finally {
      bitmap.close();
    }
  }
}

function backupEnvelope(values, exportedAt = new Date().toISOString(), categories = null, topics = null) {
  return { format: BACKUP_FORMAT, version: topics !== null ? 3 : categories === null ? 1 : 2,
    exportedAt, records: values, ...(categories === null ? {} : { categories }),
    ...(topics === null ? {} : { topics }) };
}

export function assertBackupBudget(values, maxBytes = LIMITS.maxBackupBytes, categories = null, topics = null) {
  if (!Array.isArray(values)) invalid("Backup records must be an array.");
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) invalid("Backup byte limit must be a positive safe integer.");
  const encoder = new TextEncoder();
  let bytes = encoder.encode(JSON.stringify(backupEnvelope([], "2000-01-01T00:00:00.000Z", categories, topics), null, 2)).byteLength;
  if (values.length) {
    // Replace [] with [newline ... newline  ] and indent every record line by four spaces.
    bytes += 4 + (values.length - 1) * 2;
    for (const value of values) {
      const text = JSON.stringify(value, null, 2);
      bytes += encoder.encode(text).byteLength + text.split("\n").length * 4;
      if (bytes > maxBytes) invalid(`Library export exceeds the ${maxBytes}-byte backup file limit.`);
    }
  }
  if (bytes > maxBytes) invalid(`Library export exceeds the ${maxBytes}-byte backup file limit.`);
  return bytes;
}

export function mergeRecords(existing, incoming) {
  const current = records(existing, "Existing records");
  const additions = records(incoming, "Incoming records");
  const used = new Set(current.map(record => record.id));
  if (used.size !== current.length) invalid("Existing records contain conflicting IDs.");
  const byUrl = new Map(current.map(record => [record.url, record]));
  for (const record of additions) {
    const old = byUrl.get(record.url);
    if (!old) {
      byUrl.set(record.url, { ...record, id: newId(used) });
      continue;
    }
    byUrl.set(record.url, {
      ...old,
      categoryId: record.lastSavedAt > old.lastSavedAt ? record.categoryId : old.categoryId,
      ...((record.lastSavedAt > old.lastSavedAt && record.customTitle) ?
        { title: record.customTitle, customTitle: record.customTitle } :
        old.customTitle ? { title: old.customTitle, customTitle: old.customTitle } :
        record.customTitle ? { title: record.customTitle, customTitle: record.customTitle } :
        { title: record.lastSavedAt > old.lastSavedAt ? record.title : old.title }),
      firstSavedAt: record.firstSavedAt < old.firstSavedAt ? record.firstSavedAt : old.firstSavedAt,
      lastSavedAt: record.lastSavedAt > old.lastSavedAt ? record.lastSavedAt : old.lastSavedAt,
      screenshot: latestImage(old.screenshot, record.screenshot),
    });
  }
  const merged = records([...byUrl.values()], "Merged library");
  assertBackupBudget(merged);
  return merged;
}

function preview(existing, incoming) {
  const urls = new Set(existing.map(record => record.url));
  const overlapCount = incoming.filter(record => urls.has(record.url)).length;
  return {
    newCount: incoming.length - overlapCount,
    overlapCount,
    unsupportedCount: incoming.filter(record => !validUrl(record.url, "Record URL")).length,
    total: incoming.length,
  };
}

function checkNames(values) {
  if (values.length > LIMITS.maxRecords ||
      new TextEncoder().encode(JSON.stringify(values)).byteLength > 5 * 1024 * 1024) {
    invalid("Custom-name storage is full; existing names were not changed.");
  }
}

function renamedImport(values, incoming, names) {
  const merged = mergeRecords(values, incoming);
  const aliases = new Map(names.map((name) => [name.url, name]));
  for (const record of merged) {
    const alias = aliases.get(record.url);
    if (alias && (!record.customTitle || alias.updatedAt > record.lastSavedAt)) {
      record.title = alias.title;
      record.customTitle = alias.title;
    }
    if (record.customTitle) {
      aliases.set(record.url, { url: record.url, title: record.customTitle,
        updatedAt: alias?.updatedAt > record.lastSavedAt ? alias.updatedAt : record.lastSavedAt });
    }
  }
  assertBackupBudget(merged);
  checkNames([...aliases.values()]);
  return { records: merged, names: [...aliases.values()] };
}

function categorisedImport(values, backup, names, categories, topics) {
  const nextCategories = checkCategories(categories);
  const byName = new Map([...DEFAULT_CATEGORIES, ...nextCategories].map((category) => [nameKey(category.name), category]));
  const used = new Set([...DEFAULT_CATEGORIES, ...nextCategories].map((category) => category.id));
  const mapping = new Map(DEFAULT_CATEGORIES.map((category) => [category.id, category.id]));
  for (const category of backup.categories || []) {
    let match = byName.get(nameKey(category.name));
    if (!match) {
      match = { id: newId(used), name: category.name };
      nextCategories.push(match);
      byName.set(nameKey(match.name), match);
    }
    mapping.set(category.id, match.id);
  }
  checkCategories(nextCategories);
  const incoming = backup.records.map((record) => ({ ...record, categoryId: mapping.get(record.categoryId) }));
  const merged = renamedImport(values, incoming, names);
  checkAssignments(merged.records, nextCategories);
  const nextTopics = mergeTopics(topics, backup.topics || []);
  assertBackupBudget(merged.records, LIMITS.maxBackupBytes, nextCategories, nextTopics);
  return { ...merged, categories: nextCategories, topics: nextTopics };
}

function importSummary(values, backup, categories, topics, merged) {
  return { ...preview(values, backup.records), ...(backup.version >= 2 ? {
    categoryCount: backup.categories.length,
    newCategoryCount: merged.categories.length - categories.length
  } : {}), ...(backup.version === 3 ? {
    topicCount: backup.topics.length, newTopicCount: merged.topics.length - topics.length
  } : {}) };
}

export class Library {
  constructor(options = {}) {
    if (typeof options === "string") options = { databaseName: options };
    this.databaseName = options.databaseName ?? "edge-tab-manager";
    this.indexedDB = options.indexedDB ?? globalThis.indexedDB;
    this.opening = null;
  }

  async open() {
    if (!this.indexedDB) throw new Error("IndexedDB is unavailable; the library cannot be persisted.");
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        const request = this.indexedDB.open(this.databaseName, 4);
        let blocked = false;
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("records")) {
            request.result.createObjectStore("records", { keyPath: "id" });
          }
          if (!request.result.objectStoreNames.contains("names")) {
            request.result.createObjectStore("names", { keyPath: "url" });
          }
          if (!request.result.objectStoreNames.contains("categories")) {
            request.result.createObjectStore("categories", { keyPath: "id" });
          }
          if (!request.result.objectStoreNames.contains("topics")) {
            request.result.createObjectStore("topics", { keyPath: "id" });
          }
        };
        request.onerror = () => {
          if (!blocked) this.opening = null;
          reject(request.error);
        };
        request.onblocked = () => {
          blocked = true;
          this.opening = null;
          reject(new Error("Library database upgrade is blocked. Close other dashboard instances and retry."));
        };
        request.onsuccess = () => {
          const database = request.result;
          if (blocked) {
            database.close();
            return;
          }
          database.onversionchange = () => {
            database.close();
            this.opening = null;
          };
          resolve(database);
        };
      });
    }
    return this.opening;
  }

  async transact(mode, action) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["records", "names", "categories", "topics"], mode);
      const store = transaction.objectStore("records");
      const namesStore = transaction.objectStore("names");
      const categoriesStore = transaction.objectStore("categories");
      const topicsStore = transaction.objectStore("topics");
      let result;
      let error;
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = event => { error ??= event.target.error ?? transaction.error; };
      transaction.onabort = () => reject(error ?? transaction.error ?? new Error("Library transaction aborted."));
      const request = store.getAll();
      const namesRequest = namesStore.getAll();
      const categoriesRequest = categoriesStore.getAll();
      const topicsRequest = topicsStore.getAll();
      let completed = 0;
      const complete = () => {
        if (++completed !== 4) return;
        try {
          // No awaiting here: the read and all writes remain in this single active transaction.
          result = action(request.result.map((record) => ({ ...record, categoryId: record.categoryId ?? "uncategorised" })),
            store, namesRequest.result, namesStore, categoriesRequest.result, categoriesStore,
            topicsRequest.result, topicsStore);
        } catch (cause) {
          error = cause;
          transaction.abort();
        }
      };
      request.onsuccess = complete;
      namesRequest.onsuccess = complete;
      categoriesRequest.onsuccess = complete;
      topicsRequest.onsuccess = complete;
    });
  }

  async list() {
    return this.transact("readonly", values => values);
  }

  async names() {
    return this.transact("readonly", (_values, _store, names) =>
      Object.fromEntries(names.map((name) => [name.url, name.title])));
  }

  async snapshot() {
    return this.transact("readonly", (saved, _store, names, _namesStore, categories, _categoriesStore, topics) => ({
      saved, names: Object.fromEntries(names.map((name) => [name.url, name.title])),
      categories: [...DEFAULT_CATEGORIES, ...categories], topics
    }));
  }

  async saveTopic(title) {
    title = topicTitle(title);
    return this.transact("readwrite", (values, _store, _names, _namesStore, categories, _categoriesStore, topics, topicsStore) => {
      const existing = topics.find((topic) => nameKey(topic.title) === nameKey(title));
      if (existing) return existing;
      const now = new Date().toISOString();
      const topic = { id: newId(new Set(topics.map((item) => item.id))), title, createdAt: now, updatedAt: now };
      const next = checkTopics([...topics, topic]);
      assertBackupBudget(values, LIMITS.maxBackupBytes, categories, next);
      topicsStore.put(topic);
      return topic;
    });
  }

  async editTopic(id, title) {
    title = topicTitle(title);
    return this.transact("readwrite", (values, _store, _names, _namesStore, categories, _categoriesStore, topics, topicsStore) => {
      const existing = topics.find((topic) => topic.id === id);
      if (!existing) invalid("Topic no longer exists. Refresh the list.");
      const now = new Date().toISOString();
      const topic = { ...existing, title, updatedAt: existing.updatedAt > now ? existing.updatedAt : now };
      const next = checkTopics(topics.map((item) => item.id === id ? topic : item));
      assertBackupBudget(values, LIMITS.maxBackupBytes, categories, next);
      topicsStore.put(topic);
      return topic;
    });
  }

  async deleteTopics(ids) {
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) invalid("Delete requires an array of topic IDs.");
    return this.transact("readwrite", (_values, _store, _names, _namesStore, _categories, _categoriesStore, topics, topicsStore) => {
      const selected = new Set(ids);
      const existing = new Set(topics.map((topic) => topic.id));
      if ([...selected].some((id) => !existing.has(id))) invalid("Topic no longer exists. Refresh the list.");
      for (const id of selected) topicsStore.delete(id);
      return selected.size;
    });
  }

  async addCategory(name) {
    name = categoryName(name);
    return this.transact("readwrite", (values, _store, _names, _namesStore, categories, categoriesStore, topics) => {
      const category = { id: newId(new Set([...DEFAULT_CATEGORIES, ...categories].map((item) => item.id))), name };
      const next = checkCategories([...categories, category]);
      assertBackupBudget(values, LIMITS.maxBackupBytes, next, topics);
      categoriesStore.put(category);
      return category;
    });
  }

  async renameCategory(id, name) {
    name = categoryName(name);
    return this.transact("readwrite", (values, _store, _names, _namesStore, categories, categoriesStore, topics) => {
      if (!categories.some((category) => category.id === id)) invalid("Only an existing custom category can be edited.");
      const next = checkCategories(categories.map((category) => category.id === id ? { id, name } : category));
      assertBackupBudget(values, LIMITS.maxBackupBytes, next, topics);
      categoriesStore.put({ id, name });
      return { id, name };
    });
  }

  async deleteCategory(id) {
    return this.transact("readwrite", (values, store, _names, _namesStore, categories, categoriesStore, topics) => {
      if (!categories.some((category) => category.id === id)) invalid("Only an existing custom category can be deleted.");
      const now = new Date().toISOString();
      const next = values.map((record) => record.categoryId === id ? { ...record, categoryId: "uncategorised",
        lastSavedAt: record.lastSavedAt > now ? record.lastSavedAt : now } : record);
      assertBackupBudget(next, LIMITS.maxBackupBytes, categories.filter((category) => category.id !== id), topics);
      const affected = new Set(values.filter((record) => record.categoryId === id).map((record) => record.id));
      for (const record of next) if (affected.has(record.id)) store.put(record);
      categoriesStore.delete(id);
      return { movedCount: affected.size };
    });
  }

  async rename(url, title) {
    validUrl(url, "Link URL");
    string(title, "Custom name", LIMITS.maxTitleLength);
    title = title.trim();
    if (!title) invalid("Custom name must not be blank.");
    return this.transact("readwrite", (values, store, names, namesStore, categories, _categoriesStore, topics) => {
      const now = new Date().toISOString();
      const alias = { url, title, updatedAt: now };
      const nextNames = [...names.filter((name) => name.url !== url), alias];
      checkNames(nextNames);
      const next = values.map((record) => record.url === url ? {
        ...record, title, customTitle: title,
        lastSavedAt: record.lastSavedAt > now ? record.lastSavedAt : now
      } : record);
      assertBackupBudget(next, LIMITS.maxBackupBytes, categories, topics);
      for (const record of next) if (record.url === url) store.put(record);
      namesStore.put(alias);
      return alias;
    });
  }

  async save({ url, title, screenshot = null, categoryId = "work" }) {
    validUrl(url, "Saved URL", true);
    string(title, "Saved title", LIMITS.maxTitleLength, true);
    let checkedImage = null;
    if (screenshot !== null) {
      checkedImage = image(screenshot, url, "Saved screenshot").screenshot;
      await validateDecodedImages([{ url, screenshot: checkedImage }]);
    }
    return this.transact("readwrite", (values, store, names, _namesStore, categories, _categoriesStore, topics) => {
      checkAssignments([{ categoryId }], categories);
      const old = values.find(record => record.url === url);
      const customTitle = names.find((name) => name.url === url)?.title || old?.customTitle;
      const now = new Date().toISOString();
      const saved = {
        id: old?.id ?? newId(new Set(values.map(record => record.id))),
        url,
        categoryId,
        title: customTitle || title,
        ...(customTitle ? { customTitle } : {}),
        firstSavedAt: old?.firstSavedAt ?? now,
        lastSavedAt: old && old.lastSavedAt > now ? old.lastSavedAt : now,
        screenshot: latestImage(old?.screenshot ?? null, checkedImage),
      };
      const next = records([...values.filter(record => record.url !== url), saved], "Saved library");
      assertBackupBudget(next, LIMITS.maxBackupBytes, categories, topics);
      store.put(saved);
      return saved;
    });
  }

  async delete(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== "string")) {
      invalid("Delete requires an array of saved-record IDs.");
    }
    const selected = new Set(ids);
    return this.transact("readwrite", (values, store) => {
      let count = 0;
      for (const record of values) {
        if (selected.has(record.id)) {
          store.delete(record.id);
          count++;
        }
      }
      return count;
    });
  }

  async exportBackup() {
    return this.transact("readonly", (values, _store, _names, _namesStore, categories, _categoriesStore, topics) => {
      const backup = validateBackup(backupEnvelope(values, new Date().toISOString(), categories, topics));
      assertBackupBudget(backup.records, LIMITS.maxBackupBytes, categories, topics);
      return JSON.stringify(backup, null, 2);
    });
  }

  async previewImport(text) {
    const incoming = validateBackup(text);
    await validateDecodedImages(incoming.records);
    return this.transact("readonly", (values, _store, names, _namesStore, categories, _categoriesStore, topics) => {
      const merged = categorisedImport(values, incoming, names, categories, topics);
      return importSummary(values, incoming, categories, topics, merged);
    });
  }

  async importBackup(text) {
    const incoming = validateBackup(text);
    await validateDecodedImages(incoming.records);
    return this.transact("readwrite", (values, store, names, namesStore, categories, categoriesStore, topics, topicsStore) => {
      const merged = categorisedImport(values, incoming, names, categories, topics);
      const result = importSummary(values, incoming, categories, topics, merged);
      for (const record of merged.records) store.put(record);
      for (const name of merged.names) namesStore.put(name);
      for (const category of merged.categories) categoriesStore.put(category);
      for (const topic of merged.topics) topicsStore.put(topic);
      return result;
    });
  }
}

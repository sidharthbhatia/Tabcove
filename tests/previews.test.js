import test from "node:test";
import assert from "node:assert/strict";
import { matchPreviews, planPreviewWrite, previewKey } from "../lib/previews.js";

const tab = (id, url = `https://example.test/${id}`) => ({ id, url });
const entry = (item, capturedAt = "2026-01-01T00:00:00.000Z", data = "image") => ({
  key: previewKey(item), url: item.url, screenshot: { url: item.url, capturedAt, dataUrl: data }
});

test("captures beyond old session budget do not evict other open-tab previews", () => {
  const tabs = Array.from({ length: 100 }, (_, index) => tab(index));
  let records = [];
  for (const item of tabs) records = planPreviewWrite(records, entry(item, undefined, "a".repeat(80_000)), tabs);
  assert.equal(records.length, tabs.length);
  assert(matchPreviews(records, tabs).get(0)?.screenshot);
});

test("budget exhaustion fails before mutation instead of silently evicting live previews", () => {
  const first = entry(tab(1));
  const records = [first];
  const budget = Buffer.byteLength(JSON.stringify(first)) + 10;
  assert.throws(() => planPreviewWrite(records, entry(tab(2)), [tab(1), tab(2)], budget), /Existing screenshots were kept/);
  assert.deepEqual(records, [first]);
});

test("closed-URL history is reclaimed but duplicate active tab captures stay distinct", () => {
  const one = tab(1, "https://same.test/");
  const two = tab(2, one.url);
  const stale = tab(3);
  const next = planPreviewWrite([entry(one), entry(two), entry(stale)], entry(tab(4)),
    [one, two, tab(4)]);
  assert.equal(next.length, 3);
  assert(next.some((item) => item.key === previewKey(one)));
  assert(next.some((item) => item.key === previewKey(two)));
  assert(!next.some((item) => item.url === stale.url));
});

test("exact tab capture wins; restored tab uses latest matching URL, never another page", () => {
  const one = tab(1, "https://same.test/");
  const two = tab(2, one.url);
  const records = [entry(one), entry(two, "2026-02-01T00:00:00.000Z")];
  const matches = matchPreviews(records, [one, tab(42, one.url), tab(1, "https://different.test/")]);
  assert.equal(matches.get(42).key, previewKey(two));
  assert.equal(matches.get(1), null);
  assert.equal(matchPreviews(records, [one]).get(1).key, previewKey(one));
});

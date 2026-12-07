import { readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import assert from "node:assert/strict";

const root = process.cwd();
const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
assert.equal(manifest.version, pkg.version, "Manifest and package versions must match.");
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.incognito, "not_allowed");
assert.deepEqual(manifest.permissions.sort(), ["storage", "tabs"]);
assert.deepEqual(manifest.optional_host_permissions, ["<all_urls>"]);
assert.equal(manifest.host_permissions, undefined, "Broad host access must remain optional.");
for (const file of [manifest.background.service_worker, "dashboard.html", "dashboard.css", "dashboard.js"]) {
  assert((await readFile(file)).length > 0, `${file} is empty`);
}
async function scan(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (["node_modules", "dist", "test-results"].includes(entry.name)) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await scan(file);
    else if (file.endsWith(".js")) execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  }
}
await scan(root);
const html = await readFile("dashboard.html", "utf8");
assert(!/<script[^>]+src=["']https?:/i.test(html), "Remote scripts forbidden.");
assert(!/\son\w+=/i.test(html), "Inline handlers forbidden.");
const css = await readFile("dashboard.css", "utf8");
assert(!/@import|url\(["']?https?:/i.test(css), "Remote styles/assets forbidden.");
const dashboard = await readFile("dashboard.js", "utf8");
for (const match of dashboard.matchAll(/\$\("([\w-]+)"\)/g)) {
  assert(html.includes(`id="${match[1]}"`), `Missing HTML control: ${match[1]}`);
}
console.log("PASS: manifest, optional permissions, local assets, DOM controls, and all JavaScript syntax.");

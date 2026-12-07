import { mkdir, cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const output = path.resolve("dist", "Edge-Tab-Manager");
await mkdir(output, { recursive: true });
for (const file of ["manifest.json", "background.js", "dashboard.html", "dashboard.css", "dashboard.js", "lib", "icons", "README.md"]) {
  await cp(path.resolve(file), path.join(output, file), { recursive: true });
}
const manifest = JSON.parse(await readFile(path.join(output, "manifest.json"), "utf8"));
if (manifest.host_permissions) throw new Error("Packaged extension must not pregrant broad host permissions.");
await writeFile(path.join(output, "VERSION"), `${manifest.version}\n`);
console.log(`Load unpacked extension from: ${output}`);

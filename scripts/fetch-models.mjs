// Puts the translation models next to the app, for hosts without functions.
// All of them by default; a few with: node scripts/fetch-models.mjs ko ja
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STORAGE = "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/";
const root = fileURLToPath(new URL("../public/", import.meta.url));
const models = JSON.parse(await readFile(new URL("../src/mt/models.json", import.meta.url), "utf8"));
const wanted = process.argv.slice(2);
const files = Object.entries(models)
  .filter(([pair]) => pair === "en-ar" || !wanted.length || wanted.includes(pair.split("-")[0]))
  .flatMap(([, model]) => Object.values(model).filter((file) => typeof file === "object"));

let next = 0;
let bytes = 0;
async function work() {
  while (next < files.length) {
    const { path: name, size } = files[next++];
    const target = path.join(root, name);
    bytes += size;
    if ((await stat(target).catch(() => null))?.size === size) continue;
    const response = await fetch(STORAGE + name);
    const body = Buffer.from(await response.arrayBuffer());
    if (!response.ok || body.length !== size) throw new Error(`${name}: HTTP ${response.status}, ${body.length} of ${size} bytes`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
}
await Promise.all(Array.from({ length: 6 }, work));
console.log(`${files.length} files, ${(bytes / 1e6).toFixed(0)} MB`);

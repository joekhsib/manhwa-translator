// Refreshes src/mt/models.json from Mozilla's list of Firefox Translations models.
// Run by hand when newer models are wanted: npm run update-models
import { writeFile } from "node:fs/promises";

const REGISTRY =
  "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json";
const LANGUAGES = [
  "ko", "ja", "zh", "zh_hant", "fr", "es", "pt", "de", "it", "nl", "id", "ms", "tr", "pl",
  "cs", "ro", "hu", "sv", "da", "fi", "ru", "uk", "th", "vi", "hi", "el",
];
const ORDER = ["base-memory", "tiny", "base"];
// Their smallest models read almost as well and run more than twice as fast.
const QUICK = new Set(["ko-en", "ja-en", "zh-en"]);

const registry = await (await fetch(REGISTRY)).json();
const pairs = {};
for (const pair of ["en-ar", ...LANGUAGES.map((code) => `${code}-en`)]) {
  const released = (registry.models[pair] ?? []).filter((model) => model.releaseStatus?.startsWith("Release"));
  if (QUICK.has(pair)) released.unshift(...registry.models[pair].filter((model) => model.architecture === "tiny"));
  else released.sort((a, b) => ORDER.indexOf(a.architecture) - ORDER.indexOf(b.architecture));
  const files = released[0]?.files;
  if (!files) throw new Error(`no released model for ${pair}`);
  const entry = { sha256: files.model.uncompressedHash };
  for (const [role, file] of Object.entries(files)) {
    const head = await fetch(`${registry.baseUrl}/${file.path}`, { method: "HEAD" });
    entry[role] = { path: file.path, size: Number(head.headers.get("content-length")) };
  }
  pairs[pair] = entry;
  const total = Object.values(entry).reduce((sum, file) => sum + (file.size ?? 0), 0);
  console.log(pair, released[0].architecture, (total / 1e6).toFixed(1) + " MB");
}
await writeFile(new URL("../src/mt/models.json", import.meta.url), JSON.stringify(pairs, null, 1) + "\n");

// Copies the app refusals (`refusal.containers.*`) from the dashboard's catalogues into
// src/refusals.generated.json, for every language this extension ships an l10n bundle in.
//
//   node scripts/refusals.mjs           write
//   node scripts/refusals.mjs --check   exit 1 when the file is behind the dashboard
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const locales = join(root, "..", "..", "dashboard", "src", "i18n", "locales");
const out = join(root, "src", "refusals.generated.json");

if (!existsSync(locales)) {
  console.error("The dashboard's catalogues are not here: run this in the platform repository.");
  process.exit(1);
}
const result = {};
for (const file of readdirSync(join(root, "l10n")).sort()) {
  const lang = /^bundle\.l10n\.(.+)\.json$/.exec(file)?.[1];
  if (!lang) continue;
  const all = JSON.parse(readFileSync(join(locales, `${lang}.json`), "utf8"));
  const keys = Object.keys(all).filter((k) => k.startsWith("refusal.containers."));
  if (!keys.length) throw new Error(`${lang}: no refusal.containers.* in the dashboard catalogue`);
  result[lang] = Object.fromEntries(keys.sort().map((k) => [k, all[k]]));
}
const text = JSON.stringify(result, null, 2) + "\n";
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== text) {
    console.error("src/refusals.generated.json is behind the dashboard: node scripts/refusals.mjs");
    process.exit(1);
  }
} else writeFileSync(out, text);

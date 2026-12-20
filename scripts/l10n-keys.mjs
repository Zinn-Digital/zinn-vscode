// Lists every runtime string the extension passes to `vscode.l10n.t("…")`, and checks that each
// shipped l10n bundle translates every one of them and nothing else (CLAUDE.md §2.21: a used key
// EXISTS, and every locale carries the SAME key set). Exit 1 on any gap.
//
//   node scripts/l10n-keys.mjs           check
//   node scripts/l10n-keys.mjs --list    print the keys as a JSON object (for a new bundle)
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function runtimeKeys() {
  const keys = new Set();
  for (const f of readdirSync(join(root, "src"))) {
    if (!f.endsWith(".ts")) continue;
    const src = readFileSync(join(root, "src", f), "utf8");
    for (const m of src.matchAll(/l10n\.t\(\s*"((?:[^"\\]|\\.)*)"/g))
      keys.add(JSON.parse(`"${m[1]}"`));
  }
  return [...keys].sort();
}

export function manifestKeys() {
  const pkg = readFileSync(join(root, "package.json"), "utf8");
  return [...new Set([...pkg.matchAll(/"%([a-zA-Z.]+)%"/g)].map((m) => m[1]))].sort();
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const keys = runtimeKeys();
  if (process.argv.includes("--list")) {
    console.log(JSON.stringify(Object.fromEntries(keys.map((k) => [k, k])), null, 2));
    process.exit(0);
  }
  const problems = [];
  for (const f of readdirSync(join(root, "l10n"))) {
    const bundle = JSON.parse(readFileSync(join(root, "l10n", f), "utf8"));
    for (const k of keys)
      if (!(k in bundle) || !String(bundle[k]).trim())
        problems.push(`${f}: missing ${JSON.stringify(k)}`);
    for (const k of Object.keys(bundle))
      if (!keys.includes(k)) problems.push(`${f}: unused ${JSON.stringify(k)}`);
  }
  const base = JSON.parse(readFileSync(join(root, "package.nls.json"), "utf8"));
  for (const f of readdirSync(root).filter((n) => /^package\.nls\.[a-z-]+\.json$/i.test(n))) {
    const loc = JSON.parse(readFileSync(join(root, f), "utf8"));
    for (const k of Object.keys(base)) if (!(k in loc)) problems.push(`${f}: missing ${k}`);
  }
  for (const k of manifestKeys()) if (!(k in base)) problems.push(`package.nls.json: missing ${k}`);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`l10n OK: ${keys.length} runtime strings, ${manifestKeys().length} manifest strings`);
}

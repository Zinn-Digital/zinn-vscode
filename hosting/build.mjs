import { build } from "esbuild";

// One self-contained CommonJS file: the extension host loads `dist/extension.js` and provides
// `vscode` itself. The workspace SDK (`@zinn/sdk-ts`, generated from openapi/openapi.yaml) and
// openapi-fetch are bundled IN, because they are not on the public registry under that name and
// the packaged .vsix carries no node_modules (`vsce package --no-dependencies`).
await build({
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  external: ["vscode"],
  sourcemap: false,
  minify: true,
  legalComments: "none",
  logLevel: "info",
});

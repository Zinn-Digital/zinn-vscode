// End-to-end run: downloads a real VS Code (stable), loads the BUILT extension (dist/), and runs
// test/e2e/suite.cjs inside its extension host against the LIVE Zinn API.
//
//   ZINN_E2E_KEY_FILE=<file holding a zdk_ key>  ZINN_E2E_APP_ID=<an app in that org>  \
//     xvfb-run -a node test/e2e/run.mjs
//
// The key is read from a file (never argv, never printed). @vscode/test-electron is fetched with
// `pnpm dlx` by the release script rather than added to the workspace lockfile.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const { runTests } = await import(process.env.ZINN_TEST_ELECTRON || "@vscode/test-electron");

const code = await runTests({
  version: process.env.ZINN_E2E_VSCODE_VERSION || "stable",
  extensionDevelopmentPath: join(here, "..", ".."),
  extensionTestsPath: join(here, "suite.cjs"),
  launchArgs: [
    "--disable-extensions",
    "--disable-workspace-trust",
    "--locale",
    process.env.ZINN_E2E_LOCALE || "en",
  ],
  extensionTestsEnv: {
    ZINN_E2E_KEY_FILE: process.env.ZINN_E2E_KEY_FILE ?? "",
    ZINN_E2E_APP_ID: process.env.ZINN_E2E_APP_ID ?? "",
    ZINN_E2E_REPORT: process.env.ZINN_E2E_REPORT ?? "",
  },
}).catch((err) => {
  console.error(err);
  return 1;
});
process.exit(code);

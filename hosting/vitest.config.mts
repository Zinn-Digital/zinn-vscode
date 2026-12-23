import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The real `vscode` module only exists inside the extension host; unit tests use a stub
    // that records what the extension registered (test/vscode-stub.ts).
    alias: { vscode: fileURLToPath(new URL("../test/vscode-stub.ts", import.meta.url)) },
  },
  test: {
    include: ["test/*.test.ts"],
    environment: "node",
  },
});

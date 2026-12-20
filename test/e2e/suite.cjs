// Runs INSIDE a real VS Code extension host (see run.mjs). Drives the installed extension only
// through its contributed commands and views, against the live API, and writes a JSON report.
/* eslint-disable @typescript-eslint/no-require-imports */
const vscode = require("vscode");
const fs = require("node:fs");
const assert = require("node:assert/strict");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what, ms = 240000, every = 5000) {
  const until = Date.now() + ms;
  let last;
  while (Date.now() < until) {
    last = await fn();
    if (last) return last;
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}`);
}

exports.run = async function run() {
  const report = { steps: [], ok: false };
  const step = (name, detail) => {
    report.steps.push({ name, detail, at: new Date().toISOString() });
    console.log(`E2E ${name}: ${JSON.stringify(detail)}`);
  };
  try {
    const ext = vscode.extensions.getExtension("zinn-digital.zinn");
    assert.ok(ext, "extension zinn-digital.zinn is installed");
    const api = await ext.activate();
    step("activated", {
      version: ext.packageJSON.version,
      vscode: vscode.version,
      language: vscode.env.language,
    });

    const all = await vscode.commands.getCommands(true);
    for (const c of ext.packageJSON.contributes.commands)
      assert.ok(all.includes(c.command), `command ${c.command}`);
    step("commands", ext.packageJSON.contributes.commands.length);

    assert.equal(typeof vscode.lm.registerMcpServerDefinitionProvider, "function");
    step("mcp-api-present", true);

    const key = fs.readFileSync(process.env.ZINN_E2E_KEY_FILE, "utf8").trim();
    assert.equal(
      await vscode.commands.executeCommand("zinn.signIn", "zdk_live_not-a-real-key-000"),
      undefined,
    );
    step("bad-key-refused", true);
    assert.equal(await vscode.commands.executeCommand("zinn.signIn", key), true);
    step("signed-in", true);

    const sites = await api.sites.getChildren();
    assert.ok(sites.length > 0 && sites[0].kind === "site", "sites listed");
    step("sites", { count: sites.length, first: sites[0].site.primary_domain });

    const appId = process.env.ZINN_E2E_APP_ID;
    const apps = await api.apps.getChildren();
    const node = apps.find((n) => n.kind === "app" && n.app.id === appId);
    assert.ok(node, `app ${appId} listed`);
    step("apps", { count: apps.length, app: node.app.name, host: node.app.host });

    const client = await api.session.apiClient();
    const r1 = await vscode.commands.executeCommand(
      "zinn.deploy",
      node,
      "nginxinc/nginx-unprivileged:1.29-alpine",
    );
    assert.ok(r1 && r1.number >= 1, "deploy returned a release");
    assert.match(r1.image, /@sha256:[a-f0-9]{64}$/, "the tag was pinned to a digest");
    step("deploy-1", { release: r1.number, status: r1.status, image: r1.image });
    await waitFor(
      async () =>
        (await client.releases(appId)).find((r) => r.number === r1.number && r.status === "live"),
      "release 1 live",
    );
    step("deploy-1-live", r1.number);

    const r2 = await vscode.commands.executeCommand(
      "zinn.deploy",
      node,
      "nginxinc/nginx-unprivileged:1.28-alpine",
    );
    step("deploy-2", { release: r2.number, status: r2.status });
    await waitFor(
      async () =>
        (await client.releases(appId)).find((r) => r.number === r2.number && r.status === "live"),
      "release 2 live",
    );
    step("deploy-2-live", r2.number);

    const live = await waitFor(async () => {
      const app = await client.getApp(appId);
      if (app.status !== "running") return undefined;
      const res = await fetch(`https://${app.host}/`, { redirect: "follow" }).catch(
        () => undefined,
      );
      return res && res.status === 200
        ? { url: `https://${app.host}/`, status: res.status }
        : undefined;
    }, "live URL answering 200");
    step("live-url", live);

    const logs = await vscode.commands.executeCommand("zinn.logs", node);
    assert.ok(typeof logs === "string" && logs.length > 0, "logs returned");
    step("logs", { chars: logs.length, head: logs.split("\n")[0] });

    const rb = await vscode.commands.executeCommand("zinn.rollback", node, r1.number);
    assert.ok(rb && rb.number > r2.number, "rollback made a new release");
    step("rollback", { release: rb.number, rollback_of: rb.rollback_of, image: rb.image });
    await waitFor(
      async () =>
        (await client.releases(appId)).find((r) => r.number === rb.number && r.status === "live"),
      "rollback live",
    );
    step("rollback-live", rb.number);

    await vscode.commands.executeCommand("zinn.signOut");
    assert.equal(await api.session.signedIn(), false);
    step("signed-out", true);
    report.ok = true;
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err);
    throw err;
  } finally {
    if (process.env.ZINN_E2E_REPORT)
      fs.writeFileSync(process.env.ZINN_E2E_REPORT, JSON.stringify(report, null, 2));
  }
};

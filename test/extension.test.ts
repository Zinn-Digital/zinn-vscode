import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as vscode from "./vscode-stub";
import { activate, SECRET_API_KEY, SECRET_MCP_TOKEN } from "../src/extension";

const KEY = "zdk_live_abcdefghijklmnop";

function boot() {
  vscode.registry.commands.clear();
  vscode.registry.mcpProviders.clear();
  vscode.registry.messages.length = 0;
  vscode.registry.opened.length = 0;
  const ctx = vscode.makeContext();
  activate(ctx as never);
  return ctx;
}

describe("activation", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string) => {
        const url = input instanceof Request ? input.url : String(input);
        const body = url.includes("/v1/api-keys/current")
          ? { id: "k1", org_id: "org-1", name: "k", scopes: [] }
          : { results: [], open: true };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("registers every command the manifest contributes", async () => {
    boot();
    const { readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      contributes: { commands: { command: string }[] };
    };
    for (const c of pkg.contributes.commands)
      expect(vscode.registry.commands.has(c.command), c.command).toBe(true);
  });

  it("registers the Zinn MCP server with no Authorization header when no token is stored (browser OAuth)", async () => {
    boot();
    const p = vscode.registry.mcpProviders.get("zinn.mcp");
    expect(p).toBeDefined();
    const [def] = (await p!.provideMcpServerDefinitions()) as vscode.McpHttpServerDefinition[];
    expect(def.uri.toString()).toBe("https://api.zinndigital.com/v1/mcp");
    expect(def.headers).toEqual({});
  });

  it("sends a stored MCP token as a Bearer header and re-announces the server when it changes", async () => {
    const ctx = boot();
    const p = vscode.registry.mcpProviders.get("zinn.mcp")!;
    let fired = 0;
    p.onDidChangeMcpServerDefinitions(() => fired++);
    await ctx.secrets.store(SECRET_MCP_TOKEN, "zmcp_live_abcdefghij");
    expect(fired).toBe(1);
    const [def] = (await p.provideMcpServerDefinitions()) as vscode.McpHttpServerDefinition[];
    expect(def.headers).toEqual({ Authorization: "Bearer zmcp_live_abcdefghij" });
  });

  it("stores a valid API key in SecretStorage only after the API accepted it", async () => {
    const ctx = boot();
    vscode.answers.input.push(KEY);
    expect(await vscode.commands.executeCommand("zinn.signIn")).toBe(true);
    expect(ctx._secrets.get(SECRET_API_KEY)).toBe(KEY);
    expect(vscode.workspace.settings.size).toBe(0);
  });

  it("refuses a key that is not a zdk_ key and stores nothing", async () => {
    const ctx = boot();
    vscode.answers.input.push("zmcp_live_abcdefghij");
    expect(await vscode.commands.executeCommand("zinn.signIn")).toBe(false);
    expect(ctx._secrets.has(SECRET_API_KEY)).toBe(false);
  });

  it("keeps a key the API rejects out of SecretStorage and says why", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ detail: "invalid key" }), { status: 401 })),
    );
    const ctx = boot();
    vscode.answers.input.push(KEY);
    await vscode.commands.executeCommand("zinn.signIn");
    expect(ctx._secrets.has(SECRET_API_KEY)).toBe(false);
    expect(vscode.registry.messages.at(-1)).toContain("was not accepted");
  });

  it("acts for the key's own organisation, so an app list is never asked for 'every org' (empty)", async () => {
    const ctx = boot();
    await ctx.secrets.store(SECRET_API_KEY, KEY);
    const tree = vscode.registry.trees.get("zinn.apps") as {
      getChildren: () => Promise<unknown[]>;
    };
    await tree.getChildren();
    const calls = (globalThis.fetch as unknown as { mock: { calls: [Request][] } }).mock.calls.map(
      (c) => c[0],
    );
    const list = calls.find((r) => new URL(r.url).pathname === "/v1/containers");
    expect(list?.headers.get("x-zinn-org")).toBe("org-1");
    // The engine scopes the list by the org_id QUERY, not the header (sub-account orgs got []).
    expect(new URL(list?.url ?? "http://x").searchParams.get("org_id")).toBe("org-1");
  });

  it("sign out removes both credentials", async () => {
    const ctx = boot();
    await ctx.secrets.store(SECRET_API_KEY, KEY);
    await ctx.secrets.store(SECRET_MCP_TOKEN, "zmcp_live_abcdefghij");
    await vscode.commands.executeCommand("zinn.signOut");
    expect(ctx._secrets.size).toBe(0);
  });
});

import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as vscode from "../../test/vscode-stub";
import {
  activate,
  formatBytes,
  SECRET_API_KEY,
  SECRET_MCP_TOKEN,
  sitePanelUrl,
} from "../src/extension";

const KEY = "zdk_live_abcdefghijklmnop";
const SITE = { id: "s-1", primary_domain: "example.com", status: "active" };
const calls: { method: string; url: string }[] = [];

function boot() {
  vscode.registry.commands.clear();
  vscode.registry.mcpProviders.clear();
  vscode.registry.messages.length = 0;
  vscode.registry.opened.length = 0;
  calls.length = 0;
  const ctx = vscode.makeContext();
  activate(ctx as never);
  return ctx;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("Zinn Hosting extension", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Request | string) => {
        const req = input instanceof Request ? input : new Request(String(input));
        calls.push({ method: req.method, url: req.url });
        if (req.url.includes("/cache/purge")) return json({ purged: true });
        if (req.url.endsWith("/download"))
          return json({ url: "https://dl.example/b1", expires_at: "x", size_bytes: 1, etag: "e" });
        if (req.url.includes("/backups"))
          return json({
            site_id: "s-1",
            backups: [{ id: "b1", status: "done", size_bytes: 2048 }],
          });
        if (new URL(req.url).pathname === "/v1/sites")
          return json({ data: [SITE], page: { has_more: false, next_cursor: null } });
        return json({ id: "k1", org_id: "org-1", name: "k", scopes: [] });
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("registers every command the manifest contributes, under its own ids", () => {
    boot();
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      name: string;
      contributes: { commands: { command: string }[] };
    };
    expect(pkg.name).toBe("zinn-hosting");
    for (const c of pkg.contributes.commands) {
      expect(c.command.startsWith("zinnHosting.")).toBe(true);
      expect(vscode.registry.commands.has(c.command)).toBe(true);
    }
  });

  it("every manifest string exists in English and Arabic", () => {
    const en = JSON.parse(readFileSync(new URL("../package.nls.json", import.meta.url), "utf8"));
    const ar = JSON.parse(readFileSync(new URL("../package.nls.ar.json", import.meta.url), "utf8"));
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    for (const m of raw.matchAll(/"%([^%"]+)%"/g)) {
      expect(en[m[1] as string]).toBeTruthy();
      expect(ar[m[1] as string]).toBeTruthy();
    }
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  });

  it("registers the MCP server and sends a stored token, never without one", async () => {
    const ctx = boot();
    const p = vscode.registry.mcpProviders.get("zinnHosting.mcp");
    expect(p).toBeDefined();
    const [bare] = (await p!.provideMcpServerDefinitions()) as {
      headers: Record<string, string>;
    }[];
    expect(bare!.headers.Authorization).toBeUndefined();
    await ctx.secrets.store(SECRET_MCP_TOKEN, "zmcp_live_x");
    const [withTok] = (await p!.provideMcpServerDefinitions()) as {
      headers: Record<string, string>;
    }[];
    expect(withTok!.headers.Authorization).toBe("Bearer zmcp_live_x");
  });

  it("purges the cache of the picked site with a POST", async () => {
    const ctx = boot();
    await ctx.secrets.store(SECRET_API_KEY, KEY);
    vscode.answers.quickPick.push({ label: "example.com", site: SITE });
    await vscode.registry.commands.get("zinnHosting.purgeCache")!(undefined);
    expect(
      calls.some((c) => c.method === "POST" && c.url.endsWith("/v1/sites/s-1/cache/purge")),
    ).toBe(true);
  });

  it("downloads the picked backup through a signed grant", async () => {
    const ctx = boot();
    await ctx.secrets.store(SECRET_API_KEY, KEY);
    vscode.answers.quickPick.push({ label: "example.com", site: SITE });
    vscode.answers.quickPick.push({ label: "b1", backup: { id: "b1" } });
    await vscode.registry.commands.get("zinnHosting.backups")!(undefined);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/backups/b1/download"))).toBe(
      true,
    );
    expect(vscode.registry.opened).toContain("https://dl.example/b1");
  });

  it("formats sizes and builds the dashboard link", () => {
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(0)).toBe("0 B");
    expect(sitePanelUrl("https://app.zinndigital.com", { id: "a b" })).toBe(
      "https://app.zinndigital.com/sites/a%20b",
    );
  });
});

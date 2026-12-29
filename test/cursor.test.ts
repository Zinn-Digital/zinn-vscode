import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as vscode from "./vscode-stub";
import { activate, SECRET_MCP_TOKEN } from "../src/extension";

const URL_ = "https://api.zinndigital.com/v1/mcp";
const TOKEN = "zmcp_live_abcdefghij";
const flush = () => new Promise((r) => setTimeout(r, 5));

/** Cursor as it behaves: one entry per name, and a second entry of that name is a mistake. */
function cursor() {
  const servers = new Map<string, unknown>();
  const calls: string[] = [];
  vscode.cursor.mcp = {
    registerServer: async (s) => {
      const { name, server } = s as { name: string; server: unknown };
      if (servers.has(name)) throw new Error(`already registered: ${name}`);
      calls.push(`+${name}`);
      servers.set(name, server);
    },
    unregisterServer: async (name) => {
      calls.push(`-${name}`);
      servers.delete(name);
    },
  };
  return { servers, calls };
}

function boot() {
  vscode.registry.commands.clear();
  vscode.registry.mcpProviders.clear();
  const ctx = vscode.makeContext();
  activate(ctx as never);
  return ctx;
}

describe("the MCP server in Cursor", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete vscode.cursor.mcp;
  });

  it("is registered through Cursor's own call, without a token, so Cursor signs in by browser", async () => {
    const { servers } = cursor();
    boot();
    await flush();
    expect(servers.get("zinn")).toEqual({ url: URL_ });
    expect(vscode.registry.mcpProviders.size).toBe(0);
  });

  it("is replaced, not doubled, when a token is stored and when it is removed", async () => {
    const { servers, calls } = cursor();
    const ctx = boot();
    await flush();
    await ctx.secrets.store(SECRET_MCP_TOKEN, TOKEN);
    await flush();
    expect(servers.get("zinn")).toEqual({
      url: URL_,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    await ctx.secrets.delete(SECRET_MCP_TOKEN);
    await flush();
    expect(servers.get("zinn")).toEqual({ url: URL_ });
    expect(calls).toEqual(["+zinn", "-zinn", "+zinn", "-zinn", "+zinn"]);
  });

  it("is left alone when something else changes", async () => {
    const { calls } = cursor();
    boot();
    await flush();
    await vscode.commands.executeCommand("zinn.signOut");
    await flush();
    expect(calls).toEqual(["+zinn"]);
  });

  it("uses the VS Code call in every editor without Cursor's namespace", async () => {
    boot();
    await flush();
    expect(vscode.registry.mcpProviders.has("zinn.mcp")).toBe(true);
  });
});

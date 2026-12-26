import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as vscode from "./vscode-stub";
import { ApiFailure, ZinnClient } from "../src/api";
import { activate, describeFailure, SECRET_API_KEY } from "../src/extension";
import { statusWord } from "../src/status";

const root = join(__dirname, "..");
const bundle = JSON.parse(
  readFileSync(join(root, "l10n", "bundle.l10n.ar.json"), "utf8"),
) as Record<string, string>;

// Every status the API can send: engine models ContainerApp, ContainerRelease, ContainerBuild, Site.
const STATUSES = [
  ..."created deploying running failed suspended sleeping deleting deleted".split(" "),
  ..."pending live superseded queued building succeeded".split(" "),
  ..."provisioning active restricted quarantined".split(" "),
];

const app = {
  id: "app-1",
  name: "shop",
  host: "shop.zinn.app",
  plan: "ctr_s",
  status: "running",
  status_detail: "",
  current_release: 3,
  custom_domains: [],
};
const release = {
  number: 3,
  status: "live",
  image: "i@sha256:3",
  detail: "",
  rollback_of: null,
  created_at: "2026-12-01T00:00:00Z",
};
const site = { id: "s1", primary_domain: "example.com", status: "active", stack_type: "wordpress" };

beforeEach(() => {
  const plain = vscode.l10n.t;
  vi.spyOn(vscode.l10n, "t").mockImplementation((msg: string, ...args: unknown[]) =>
    plain(bundle[msg] ?? msg, ...args),
  );
  vscode.env.language = "ar";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      const body =
        path === "/v1/api-keys/current"
          ? { id: "k1", org_id: "org-1", name: "k", scopes: [] }
          : path === "/v1/containers"
            ? { results: [app], open: true, plans: [] }
            : path === "/v1/containers/app-1"
              ? app
              : path === "/v1/containers/app-1/releases"
                ? { results: [release] }
                : path === "/v1/sites"
                  ? { data: [site], page: { has_more: false, next_cursor: null } }
                  : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  vscode.env.language = "en";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("statuses in Arabic", () => {
  it("has an Arabic word for every status the API sends", () => {
    for (const s of STATUSES) expect(statusWord(s), s).toMatch(/^[\u0600-\u06ff\s]+$/);
  });

  it("shows a status it does not know as sent", () => {
    expect(statusWord("brand_new")).toBe("brand_new");
  });

  it("uses them in the views and the status bar, and keeps the icon", async () => {
    const ctx = vscode.makeContext();
    activate(ctx as never);
    await ctx.workspaceState.update("zinn.linkedApp", "app-1");
    await ctx.secrets.store(SECRET_API_KEY, "zdk_live_abcdefghijklmnop");
    vscode.answers.quickPick.length = 0;
    await vscode.commands.executeCommand("zinn.statusMenu");
    const seen: string[] = [];
    for (const id of ["zinn.apps", "zinn.sites"]) {
      const view = vscode.registry.trees.get(id) as {
        getChildren(): Promise<unknown[]>;
        getTreeItem(n: unknown): { description?: string; iconPath?: { id: string } };
      };
      const item = view.getTreeItem((await view.getChildren())[0]);
      seen.push(`${item.description} ${item.iconPath?.id}`);
    }
    expect(seen[0]).toBe(`${bundle.running} · r3 pass`);
    expect(seen[1]).toBe(`${bundle.active} · wordpress globe`);
    const bar = vscode.registry.status!;
    expect(bar.text).toContain(bundle.running);
    expect(String((bar.tooltip as { value: string }).value)).toContain(bundle.live);
    expect(String((bar.tooltip as { value: string }).value)).not.toMatch(/\b(running|live)\b/);
  });
});

describe("refusals in Arabic", () => {
  const refused = async (refusal: unknown) => {
    const client = new ZinnClient({
      baseUrl: "https://api.example",
      apiKey: "k",
      fetch: async () =>
        new Response(JSON.stringify({ error: { code: "X", message: "Plain English.", refusal } }), {
          status: 409,
          headers: { "content-type": "application/json" },
        }),
    });
    return client.getApp("app-1").then(
      () => "",
      (err: unknown) => {
        expect(err).toBeInstanceOf(ApiFailure);
        return describeFailure(err);
      },
    );
  };

  it("says why in the editor's language", async () => {
    const said = await refused({ key: "refusal.containers.freeNoDomain", params: {} });
    expect(said).toContain("خطة مدفوعة");
    expect(said).not.toContain("Plain English.");
  });

  it("shows the API's own sentence for a key it does not carry, or in English", async () => {
    expect(await refused({ key: "refusal.containers.madeUp", params: {} })).toContain(
      "Plain English.",
    );
    expect(await refused(null)).toContain("Plain English.");
    vscode.env.language = "en";
    expect(await refused({ key: "refusal.containers.freeNoDomain", params: {} })).toContain(
      "Plain English.",
    );
  });

  // The public copy of this extension has no dashboard beside it.
  it.skipIf(!existsSync(join(root, "..", "..", "dashboard")))(
    "carries the dashboard's current words",
    () => {
      execFileSync("node", [join(root, "scripts", "refusals.mjs"), "--check"], { stdio: "pipe" });
    },
  );
});

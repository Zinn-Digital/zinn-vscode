import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as vscode from "./vscode-stub";
import { addDomain, buildSource, envNameProblem, isDomainName } from "../src/api";
import { activate, SECRET_API_KEY } from "../src/extension";
import type { PanelNode } from "../src/panels";

const KEY = "zdk_live_abcdefghijklmnop";

const base = {
  org_id: "org-1",
  plan: "ctr_s",
  status: "running",
  current_release: 3,
  created_at: "2026-12-01T00:00:00Z",
};
const makeApps = () => ({
  "app-1": {
    ...base,
    id: "app-1",
    name: "shop",
    host: "shop.zinn.app",
    custom_domains: ["www.shop.com"],
    env: { MODE: "prod", REGION: "eu" } as Record<string, string>,
    secret_names: ["API_TOKEN"],
  },
  "app-2": {
    ...base,
    id: "app-2",
    name: "blog",
    host: "blog.zinn.app",
    custom_domains: [] as string[],
    env: {} as Record<string, string>,
    secret_names: [] as string[],
  },
});
const makeBuild = (n: number, status: string, log_tail = "") => ({
  id: `b${n}`,
  number: n,
  git_url: "https://github.com/acme/shop.git",
  git_ref: "main",
  dockerfile: "Dockerfile",
  deploy: true,
  status,
  detail: status === "failed" ? "The build stopped." : "",
  image: "",
  release: null,
  created_at: "2026-12-01T00:00:00Z",
  started_at: null,
  finished_at: null,
  log_tail,
});

let apps: ReturnType<typeof makeApps>;
let builds: ReturnType<typeof makeBuild>[];
let writes: { method: string; path: string; body: unknown }[];

function boot() {
  vscode.registry.commands.clear();
  vscode.registry.messages.length = 0;
  vscode.registry.clipboard = "";
  for (const q of Object.values(vscode.answers)) q.length = 0;
  const ctx = vscode.makeContext();
  activate(ctx as never);
  return ctx;
}

async function signedIn(selected = "app-1") {
  const ctx = boot();
  await ctx.secrets.store(SECRET_API_KEY, KEY);
  await ctx.workspaceState.update("zinn.panelApp", selected);
  return ctx;
}

const rows = (view: string) =>
  (vscode.registry.trees.get(view) as { getChildren: () => Promise<PanelNode[]> }).getChildren();
const label = (n: PanelNode) =>
  n.kind === "env"
    ? `${n.name}=${n.value ?? "?"}`
    : n.kind === "domain"
      ? n.domain
      : n.kind === "build"
        ? `#${n.build.number}`
        : n.text;
const row = async (view: string, name: string) =>
  (await rows(view)).find((n) => label(n).startsWith(name));

beforeEach(() => {
  apps = makeApps();
  builds = [makeBuild(1, "failed", "npm ERR! missing script"), makeBuild(2, "succeeded", "done")];
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string) => {
      const req = input instanceof Request ? input : new Request(String(input));
      const path = new URL(req.url).pathname;
      if (req.method !== "GET")
        writes.push({ method: req.method, path, body: JSON.parse(await req.text()) });
      const [, , , id, sub, buildId] = path.split("/");
      const app = apps[id as keyof typeof apps];
      const body =
        path === "/v1/api-keys/current"
          ? { id: "k1", org_id: "org-1", name: "k", scopes: [] }
          : path === "/v1/containers"
            ? {
                // The list leaves the settings out: a panel that edits from it would wipe them.
                results: Object.values(apps).map((a) => ({ ...a, env: {}, secret_names: [] })),
                plans: [],
                open: true,
              }
            : sub === "builds"
              ? buildId
                ? builds.find((b) => b.id === buildId)
                : { results: builds }
              : app;
      return new Response(JSON.stringify(body ?? {}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("which app the panels show", () => {
  it("follows the app selected in the Apps view and names it", async () => {
    await signedIn("app-1");
    expect((await rows("zinn.env")).map(label)).toContain("MODE=prod");
    vscode.registry.views
      .get("zinn.apps")!
      .selection.fire({ selection: [{ kind: "app", app: apps["app-2"] }] });
    expect((await rows("zinn.domains")).map(label)).toEqual(["blog.zinn.app"]);
    expect(vscode.registry.views.get("zinn.domains")!.description).toBe("blog");
  });

  it("falls back to the linked app, and asks for a choice when there are several", async () => {
    const ctx = await signedIn("");
    expect((await rows("zinn.env")).map(label)).toEqual(["Select an app in the Apps view."]);
    await ctx.workspaceState.update("zinn.linkedApp", "app-2");
    expect((await rows("zinn.domains")).map(label)).toEqual(["blog.zinn.app"]);
  });
});

describe("environment", () => {
  it("shows variables with values and secrets by name only", async () => {
    await signedIn();
    expect((await rows("zinn.env")).map(label)).toEqual(["MODE=prod", "REGION=eu", "API_TOKEN=?"]);
  });

  it("adding a variable keeps the ones that are already there", async () => {
    await signedIn();
    vscode.answers.input.push("DEBUG", "1");
    vscode.answers.quickPick.push({ label: "", secret: false });
    await vscode.commands.executeCommand("zinn.env.add");
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/v1/containers/app-1",
        body: { env: { MODE: "prod", REGION: "eu", DEBUG: "1" } },
      },
    ]);
  });

  it("a new secret goes to the write-only endpoint, never into the plain variables", async () => {
    await signedIn();
    vscode.answers.input.push("DB_PASSWORD", "hunter2");
    vscode.answers.quickPick.push({ label: "", secret: true });
    await vscode.commands.executeCommand("zinn.env.add");
    expect(writes).toEqual([
      {
        method: "PUT",
        path: "/v1/containers/app-1/secrets",
        body: { set: { DB_PASSWORD: "hunter2" } },
      },
    ]);
    expect(vscode.registry.messages.join()).not.toContain("hunter2");
  });

  it("editing works from the app as it is now, not from when the list was drawn", async () => {
    await signedIn();
    const node = await row("zinn.env", "MODE");
    apps["app-1"].env.ADDED_ELSEWHERE = "x";
    vscode.answers.input.push("dev");
    await vscode.commands.executeCommand("zinn.env.edit", node);
    expect(writes[0].body).toEqual({ env: { MODE: "dev", REGION: "eu", ADDED_ELSEWHERE: "x" } });
  });

  it("removes only after a confirmation, a secret through its own endpoint", async () => {
    await signedIn();
    vscode.answers.warning.push(undefined);
    await vscode.commands.executeCommand("zinn.env.remove", await row("zinn.env", "MODE"));
    expect(writes).toEqual([]);
    vscode.answers.warning.push("Remove", "Remove");
    await vscode.commands.executeCommand("zinn.env.remove", await row("zinn.env", "MODE"));
    await vscode.commands.executeCommand("zinn.env.remove", await row("zinn.env", "API_TOKEN"));
    expect(writes.map((w) => w.body)).toEqual([
      { env: { REGION: "eu" } },
      { remove: ["API_TOKEN"] },
    ]);
  });

  it("refuses the names the platform refuses", () => {
    expect(envNameProblem("GOOD_1")).toBeUndefined();
    expect(envNameProblem("1BAD")).toBe("shape");
    expect(envNameProblem("A-B")).toBe("shape");
    expect(envNameProblem("PORT")).toBe("reserved");
    expect(envNameProblem("MODE", ["MODE"])).toBe("taken");
  });
});

describe("domains", () => {
  it("adds a domain beside the others and says where to point it", async () => {
    await signedIn();
    vscode.answers.input.push(" App.Example.com ");
    await vscode.commands.executeCommand("zinn.domains.add");
    expect(writes[0].body).toEqual({ custom_domains: ["www.shop.com", "app.example.com"] });
    expect(vscode.registry.messages.at(-1)).toBe(
      "app.example.com added. Now point a CNAME record for app.example.com at shop.zinn.app.",
    );
  });

  it("removes a custom domain, never the built-in address", async () => {
    await signedIn();
    vscode.answers.warning.push("Remove", "Remove");
    await vscode.commands.executeCommand("zinn.domains.remove", await row("zinn.domains", "shop."));
    expect(writes).toEqual([]);
    await vscode.commands.executeCommand("zinn.domains.remove", await row("zinn.domains", "www."));
    expect(writes[0].body).toEqual({ custom_domains: [] });
  });

  it("copies the address a CNAME points at", async () => {
    await signedIn();
    await vscode.commands.executeCommand(
      "zinn.domains.copyTarget",
      await row("zinn.domains", "www."),
    );
    expect(vscode.registry.clipboard).toBe("shop.zinn.app");
  });

  it("knows a domain name from an address", () => {
    expect(isDomainName("app.example.com")).toBe(true);
    for (const bad of ["https://app.example.com", "localhost", "a..com", "-a.com", ""])
      expect(isDomainName(bad), bad).toBe(false);
    expect(addDomain(["a.com"], "A.com")).toEqual(["a.com"]);
  });
});

describe("builds", () => {
  const channel = () => vscode.registry.channels.get("Zinn Deploy build")!.text;

  it("lists builds newest first with their source", async () => {
    await signedIn();
    expect((await rows("zinn.builds")).map(label)).toEqual(["#2", "#1"]);
    expect(buildSource(makeBuild(1, "failed"))).toBe("github.com/acme/shop@main");
    expect(buildSource({ git_url: "upload:abc", git_ref: "" })).toBe("");
  });

  it("opens a failed build's log with the reason above it", async () => {
    await signedIn();
    await vscode.commands.executeCommand("zinn.buildLog", await row("zinn.builds", "#1"));
    expect(channel()).toContain("shop #1: failed");
    expect(channel().indexOf("The build stopped.")).toBeLessThan(channel().indexOf("npm ERR!"));
  });

  it("follows a running build until it ends, then stops asking", async () => {
    builds = [makeBuild(3, "building", "step 1")];
    await signedIn();
    const node = await row("zinn.builds", "#3");
    vi.useFakeTimers();
    await vscode.commands.executeCommand("zinn.buildLog", node);
    expect(channel()).toContain("step 1");
    builds = [makeBuild(3, "succeeded", "step 1\nstep 2")];
    await vi.advanceTimersByTimeAsync(4_100);
    expect(channel()).toContain("shop #3: succeeded");
    expect(channel()).toContain("step 2");
    const reads = () =>
      vi.mocked(globalThis.fetch).mock.calls.filter((c) => (c[0] as Request).url.endsWith("/b3"))
        .length;
    const before = reads();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads()).toBe(before);
  });
});

import { describe, expect, it } from "vitest";

import {
  ApiFailure,
  errorDetail,
  failureKind,
  formatLogs,
  isPinned,
  liveUrl,
  parseImage,
  resolveDigest,
  looksLikeApiKey,
  looksLikeMcpToken,
  rollbackTargets,
  formatMoney,
  statusSummary,
  timeAgo,
  ZinnClient,
} from "../src/api";

type Call = { url: string; method: string; headers: Headers; body: string };

function fakeFetch(routes: Record<string, (call: Call) => { status: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetch = async (input: Request | string | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const call: Call = {
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: req.body ? await req.text() : "",
    };
    calls.push(call);
    const u = new URL(req.url);
    const key = `${req.method} ${u.pathname}`;
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ detail: `no route ${key}` }), { status: 599 });
    const { status, body } = route(call);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const KEY = "zdk_live_abcdefghijklmnop";
const app = {
  id: "app-1",
  org_id: "org-1",
  name: "shop",
  slug: "shop",
  host: "shop.zinn.app",
  plan: "free",
  status: "running",
  status_detail: "",
  crash: null,
  port: 8080,
  health_path: "/",
  volume: null,
  custom_domains: [] as string[],
  env: {},
  secret_names: [],
  current_release: 3,
  subscription_id: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
};

describe("credential shapes", () => {
  it("accepts only zdk_ keys as API keys and zmcp_ tokens as MCP tokens", () => {
    expect(looksLikeApiKey(KEY)).toBe(true);
    expect(looksLikeApiKey("zdk_test_abcdefghij")).toBe(true);
    expect(looksLikeApiKey("zmcp_live_abcdefghij")).toBe(false);
    expect(looksLikeApiKey("zdk_live_")).toBe(false);
    expect(looksLikeMcpToken("zmcp_live_abcdefghij")).toBe(true);
    expect(looksLikeMcpToken(KEY)).toBe(false);
  });
});

describe("errors", () => {
  it("maps statuses to the kind a person can act on", () => {
    expect(failureKind(401)).toBe("auth");
    expect(failureKind(402)).toBe("payment");
    expect(failureKind(403)).toBe("forbidden");
    expect(failureKind(404)).toBe("not_found");
    expect(failureKind(422)).toBe("invalid");
    expect(failureKind(503)).toBe("server");
  });
  it("reads detail, message or error.message from the envelope", () => {
    expect(errorDetail({ detail: "nope" }, 400)).toBe("nope");
    expect(errorDetail({ error: { message: "bad image" } }, 400)).toBe("bad image");
    expect(errorDetail(undefined, 502)).toBe("HTTP 502");
  });
});

describe("ZinnClient", () => {
  it("sends the key as a Bearer token, the org header when set, and never the key in the URL", async () => {
    const f = fakeFetch({
      "GET /v1/containers": () => ({ status: 200, body: { results: [app], open: true } }),
    });
    const c = new ZinnClient({
      baseUrl: "https://api.example.test/",
      apiKey: KEY,
      organizationId: "org-9",
      fetch: f.fetch,
    });
    const apps = await c.listApps();
    expect(apps.map((a) => a.name)).toEqual(["shop"]);
    expect(f.calls[0].headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(f.calls[0].headers.get("x-zinn-org")).toBe("org-9");
    expect(f.calls[0].url).toBe("https://api.example.test/v1/containers?org_id=org-9");
    expect(f.calls[0].url).not.toContain(KEY);
  });

  it("sends the key's own org_id on the apps list when no org is configured (sub-account orgs)", async () => {
    const f = fakeFetch({
      "GET /v1/api-keys/current": () => ({ status: 200, body: { org_id: "org-parent" } }),
      "GET /v1/containers": (call) => ({
        status: 200,
        body: {
          results: new URL(call.url).searchParams.get("org_id") === "org-parent" ? [app] : [],
          open: true,
        },
      }),
    });
    const c = new ZinnClient({ baseUrl: "https://api.example.test", apiKey: KEY, fetch: f.fetch });
    expect((await c.listApps()).map((a) => a.name)).toEqual(["shop"]);
    await c.listApps();
    expect(f.calls.filter((x) => x.url.includes("/api-keys/current"))).toHaveLength(1);
  });

  it("follows the sites cursor to the last page instead of stopping at the first", async () => {
    const f = fakeFetch({
      "GET /v1/sites": (call) => {
        const cursor = new URL(call.url).searchParams.get("cursor");
        if (!cursor)
          return {
            status: 200,
            body: {
              data: [{ id: "s1", primary_domain: "a.com" }],
              page: { has_more: true, next_cursor: "c2" },
            },
          };
        return {
          status: 200,
          body: { data: [{ id: "s2", primary_domain: "b.com" }], page: { has_more: false } },
        };
      },
    });
    const c = new ZinnClient({ baseUrl: "https://api.example.test", apiKey: KEY, fetch: f.fetch });
    const sites = await c.listSites();
    expect(sites.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(f.calls).toHaveLength(2);
  });

  it("deploys with the image in the body and an Idempotency-Key header", async () => {
    const f = fakeFetch({
      "POST /v1/containers/app-1/deploy": () => ({
        status: 202,
        body: {
          number: 4,
          image: "ghcr.io/x/y:2",
          status: "pending",
          detail: "",
          rollback_of: null,
          created_at: "t",
        },
      }),
    });
    const c = new ZinnClient({ baseUrl: "https://api.example.test", apiKey: KEY, fetch: f.fetch });
    const r = await c.deploy("app-1", "  ghcr.io/x/y:2 ", "idem-1");
    expect(r.number).toBe(4);
    expect(JSON.parse(f.calls[0].body)).toEqual({ image: "ghcr.io/x/y:2" });
    expect(f.calls[0].headers.get("idempotency-key")).toBe("idem-1");
  });

  it("turns a 402 into a payment failure carrying the API's own words", async () => {
    const f = fakeFetch({
      "POST /v1/containers/app-1/deploy": () => ({
        status: 402,
        body: { detail: "Your plan is not paid up" },
      }),
    });
    const c = new ZinnClient({ baseUrl: "https://api.example.test", apiKey: KEY, fetch: f.fetch });
    const err = await c.deploy("app-1", "img", "k").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiFailure);
    expect((err as ApiFailure).kind).toBe("payment");
    expect((err as ApiFailure).message).toBe("Your plan is not paid up");
  });

  it("turns a refused connection into a network failure, not a crash", async () => {
    const c = new ZinnClient({
      baseUrl: "https://api.example.test",
      apiKey: KEY,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof globalThis.fetch,
    });
    const err = await c.listApps().catch((e: unknown) => e);
    expect((err as ApiFailure).kind).toBe("network");
  });

  it("asks for logs with the line count and the previous flag", async () => {
    const f = fakeFetch({
      "GET /v1/containers/app-1/logs": () => ({
        status: 200,
        body: { lines: 50, previous: false, pods: [] },
      }),
    });
    const c = new ZinnClient({ baseUrl: "https://api.example.test", apiKey: KEY, fetch: f.fetch });
    await c.logs("app-1", 50);
    const q = new URL(f.calls[0].url).searchParams;
    expect(q.get("lines")).toBe("50");
    expect(q.get("previous")).toBe("false");
  });
});

describe("image pinning", () => {
  const D = `sha256:${"a".repeat(64)}`;
  it("parses Docker Hub shorthand and other registries", () => {
    expect(parseImage("nginx")).toEqual({
      registry: "registry-1.docker.io",
      repository: "library/nginx",
      tag: "latest",
    });
    expect(parseImage("nginxinc/nginx-unprivileged:1.29-alpine")).toEqual({
      registry: "registry-1.docker.io",
      repository: "nginxinc/nginx-unprivileged",
      tag: "1.29-alpine",
    });
    expect(parseImage("ghcr.io/acme/app:2")).toEqual({
      registry: "ghcr.io",
      repository: "acme/app",
      tag: "2",
    });
    expect(parseImage("localhost:5000/app")).toEqual({
      registry: "localhost:5000",
      repository: "app",
      tag: "latest",
    });
  });
  it("leaves a pinned image alone and makes no network call", async () => {
    const f = fakeFetch({});
    expect(await resolveDigest(`ghcr.io/acme/app@${D}`, f.fetch)).toBe(`ghcr.io/acme/app@${D}`);
    expect(f.calls).toHaveLength(0);
    expect(isPinned(`x@${D}`)).toBe(true);
    expect(isPinned("x:1")).toBe(false);
  });
  it("follows the registry's 401 challenge to an anonymous token, then pins the tag to its digest", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string, init?: RequestInit) => {
      calls.push(
        `${init?.method || "GET"} ${input} ${new Headers(init?.headers).get("authorization") || ""}`,
      );
      if (input.startsWith("https://auth.example/token"))
        return new Response(JSON.stringify({ token: "t0k" }), { status: 200 });
      if (new Headers(init?.headers).get("authorization") === "Bearer t0k") {
        return new Response(null, { status: 200, headers: { "docker-content-digest": D } });
      }
      return new Response(null, {
        status: 401,
        headers: { "www-authenticate": 'Bearer realm="https://auth.example/token",service="reg"' },
      });
    }) as typeof globalThis.fetch;
    expect(await resolveDigest("ghcr.io/acme/app:2", fetch)).toBe(`ghcr.io/acme/app@${D}`);
    expect(calls[1]).toContain("scope=repository%3Aacme%2Fapp%3Apull");
  });
  it("refuses when the registry has no such tag", async () => {
    const fetch = (async () =>
      new Response(null, { status: 404 })) as unknown as typeof globalThis.fetch;
    await expect(resolveDigest("ghcr.io/acme/app:nope", fetch)).rejects.toThrow(/could not find/);
  });
});

describe("helpers", () => {
  it("prefers a custom domain for the live URL", () => {
    expect(liveUrl(app)).toBe("https://shop.zinn.app");
    expect(liveUrl({ ...app, custom_domains: ["shop.example.com"] })).toBe(
      "https://shop.example.com",
    );
  });
  it("offers only earlier releases that ran, newest first", () => {
    const rel = (number: number, status: string) => ({
      number,
      status,
      image: "i",
      detail: "",
      rollback_of: null,
      created_at: "t",
    });
    const out = rollbackTargets(
      [
        rel(1, "superseded"),
        rel(2, "failed"),
        rel(3, "live"),
        rel(4, "superseded"),
        { ...rel(5, "superseded"), detail: "superseded before it ran" },
      ] as never,
      3,
    );
    expect(out.map((r) => r.number)).toEqual([4, 1]);
  });
  it("labels each pod's block and flags a pod that is not ready", () => {
    const text = formatLogs({
      lines: 2,
      cause: { cause: "", name: "" },
      previous: false,
      pods: [{ pod: "p1", ready: false, restarts: 2, text: "boom" }],
    });
    expect(text).toContain("p1 (not ready) · restarts 2");
    expect(text).toContain("boom");
    expect(
      formatLogs({ lines: 0, previous: false, pods: [], cause: { cause: "", name: "" } }),
    ).toBe("");
  });
});

describe("status bar summary (ZDGROW-08)", () => {
  const rel = (number: number, status: string, created_at = "2026-12-23T10:00:00Z") => ({
    number,
    status,
    image: "i",
    detail: "",
    rollback_of: null,
    created_at,
  });
  const plans = [
    {
      code: "free",
      price_minor: 0,
      currency: "USD",
      memory_mb: 256,
      cpu_millis: 250,
      disk_gb: 1,
      available: true,
    },
    {
      code: "ctr_s",
      price_minor: 800,
      currency: "USD",
      memory_mb: 512,
      cpu_millis: 500,
      disk_gb: 5,
      available: true,
    },
  ];

  it("names the newest release as the last deploy, the plan's monthly price and the roll-back target", () => {
    const s = statusSummary(
      { ...app, plan: "ctr_s", current_release: 3 } as never,
      [rel(1, "superseded"), rel(3, "live"), rel(2, "failed")] as never,
      plans as never,
    );
    expect(s.lastRelease?.number).toBe(3);
    expect(s.monthly).toEqual({ minor: 800, currency: "USD" });
    expect(s.rollbackTo?.number).toBe(1);
  });

  it("never guesses: no plan in the catalogue means no price, one release means no roll back", () => {
    const s = statusSummary(
      { ...app, plan: "gone" } as never,
      [rel(3, "live")] as never,
      plans as never,
    );
    expect(s.monthly).toBeUndefined();
    expect(s.rollbackTo).toBeUndefined();
    expect(statusSummary(app as never, [], []).lastRelease).toBeUndefined();
  });

  it("formats integer minor units as money and times as words in the editor's language", () => {
    expect(formatMoney(800, "USD", "en")).toBe("$8.00");
    expect(formatMoney(1234, "JPY", "en")).toBe("¥1,234");
    expect(formatMoney(800, "USD", "ar")).not.toBe("$8.00");
    const now = new Date("2026-12-23T13:00:00Z");
    expect(timeAgo("2026-12-23T10:00:00Z", now, "en")).toBe("3 hours ago");
    expect(timeAgo("2026-12-23T12:59:30Z", now, "en")).toBe("30 seconds ago");
    expect(timeAgo("2026-12-20T13:00:00Z", now, "en")).toBe("3 days ago");
  });

  it("keeps the plans from the app list call, so the bar costs no extra request", async () => {
    const { fetch, calls } = fakeFetch({
      "GET /v1/api-keys/current": () => ({
        status: 200,
        body: { id: "k", org_id: "org-1", name: "k", scopes: [] },
      }),
      "GET /v1/containers": () => ({ status: 200, body: { results: [app], open: true, plans } }),
    });
    const c = new ZinnClient({ baseUrl: "https://api.example", apiKey: KEY, fetch });
    await c.listApps();
    expect((await c.plans()).map((p) => p.code)).toEqual(["free", "ctr_s"]);
    expect(calls.filter((x) => new URL(x.url).pathname === "/v1/containers")).toHaveLength(1);
  });
});

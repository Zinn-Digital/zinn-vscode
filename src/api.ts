/**
 * The Zinn Digital® public API, as the extension uses it.
 *
 * Every path, parameter and response type here comes from `openapi/openapi.yaml` through
 * the generated `@zinn/sdk-ts` client (the same one published as `@zinn-digital/sdk`), so a
 * renamed field is a compile error in this file, never a blank tree item at runtime.
 *
 * ⛔ This module imports nothing from `vscode`: it is the part unit tests drive directly.
 */
import { createApiClient, type components, type ZinnApiClient } from "@zinn/sdk-ts";
import { refusalFrom, type Refusal } from "./refusals";

export type ContainerApp = components["schemas"]["ContainerApp"];
export type ContainerRelease = components["schemas"]["ContainerRelease"];
export type ContainerBuild = components["schemas"]["ContainerBuild"];
export type ContainerAppUpdate = components["schemas"]["ContainerAppUpdate"];
export type ContainerLogs = components["schemas"]["ContainerLogs"];
export type Site = components["schemas"]["Site"];
export type ApiKeyInfo = components["schemas"]["CurrentApiKey"];
export type ContainerPlan = components["schemas"]["ContainerAppList"]["plans"][number];

/** Why a call failed, in the four kinds the user can do something different about. */
export type ApiFailureKind =
  "auth" | "forbidden" | "payment" | "not_found" | "invalid" | "server" | "network";

export class ApiFailure extends Error {
  constructor(
    readonly kind: ApiFailureKind,
    readonly status: number,
    message: string,
    /** Why, as a key the client translates (`refusals.ts`). */
    readonly refusal?: Refusal,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

/** API keys are per organisation: `zdk_live_…` (or `zdk_test_…` for a sandbox key). */
export function looksLikeApiKey(value: string): boolean {
  return /^zdk_(live|test)_[A-Za-z0-9_-]{8,}$/.test(value.trim());
}

/** MCP connection tokens: `zmcp_live_…` / `zmcp_test_…` (accepted only on /v1/mcp). */
export function looksLikeMcpToken(value: string): boolean {
  return /^zmcp_(live|test)_[A-Za-z0-9_-]{8,}$/.test(value.trim());
}

export function failureKind(status: number): ApiFailureKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 402) return "payment";
  if (status === 404) return "not_found";
  if (status >= 400 && status < 500) return "invalid";
  return "server";
}

/** The API's error envelope carries a human `detail` (or `message`); fall back to the status. */
export function errorDetail(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    for (const key of ["detail", "message", "error"]) {
      const v = b[key];
      if (typeof v === "string" && v.trim()) return v.trim();
      if (
        v &&
        typeof v === "object" &&
        typeof (v as Record<string, unknown>).message === "string"
      ) {
        return String((v as Record<string, unknown>).message);
      }
    }
  }
  return `HTTP ${status}`;
}

export interface ZinnClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Optional `X-Zinn-Org`: act for one client organisation of a reseller key. */
  organizationId?: string;
  userAgent?: string;
  fetch?: typeof globalThis.fetch;
}

function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (result.error !== undefined || !result.response.ok) {
    const status = result.response.status;
    throw new ApiFailure(
      failureKind(status),
      status,
      errorDetail(result.error, status),
      refusalFrom(result.error),
    );
  }
  return result.data as T;
}

async function guarded<T>(
  call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try {
    result = await call();
  } catch (err) {
    if (err instanceof ApiFailure) throw err;
    throw new ApiFailure("network", 0, err instanceof Error ? err.message : String(err));
  }
  return unwrap(result);
}

/** A thin, typed client over the handful of operations the extension uses. */
export class ZinnClient {
  readonly raw: ZinnApiClient;

  constructor(private readonly opts: ZinnClientOptions) {
    this.raw = createApiClient({
      baseUrl: opts.baseUrl.replace(/\/+$/, ""),
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
    });
    const { apiKey, organizationId, userAgent } = opts;
    this.raw.use({
      onRequest({ request }) {
        request.headers.set("Authorization", `Bearer ${apiKey.trim()}`);
        request.headers.set("Accept", "application/json");
        if (organizationId) request.headers.set("X-Zinn-Org", organizationId);
        if (userAgent) request.headers.set("X-Zinn-Client", userAgent);
        return request;
      },
    });
  }

  /** The key making the call, with the organisation it belongs to (`getCurrentApiKey`). */
  async currentKey(): Promise<ApiKeyInfo> {
    return guarded(() => this.raw.GET("/v1/api-keys/current", {}));
  }

  /** Every site the key can read, following the cursor to the end (no silent first page). */
  async listSites(maxPages = 50): Promise<Site[]> {
    const out: Site[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const body = await guarded(() =>
        this.raw.GET("/v1/sites", {
          params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } },
        }),
      );
      out.push(...body.data);
      if (!body.page.has_more || !body.page.next_cursor) return out;
      cursor = body.page.next_cursor;
    }
    return out;
  }

  private orgIdMemo: string | undefined;

  /**
   * The organisation a per-org list answers for. `GET /v1/containers` returns [] for a key
   * whose org has sub-accounts unless `org_id` is sent (the engine refuses to guess), so the
   * configured org wins, else the org the key itself belongs to (`getCurrentApiKey`).
   */
  async orgId(): Promise<string> {
    if (this.opts.organizationId) return this.opts.organizationId;
    if (!this.orgIdMemo) this.orgIdMemo = (await this.currentKey()).org_id;
    return this.orgIdMemo;
  }

  async listApps(): Promise<ContainerApp[]> {
    return (await this.appsAndPlans()).results;
  }

  /** The container plans with their monthly prices (same list call; kept for the client's life). */
  async plans(): Promise<ContainerPlan[]> {
    if (!this.plansMemo) this.plansMemo = (await this.appsAndPlans()).plans;
    return this.plansMemo;
  }

  private plansMemo?: ContainerPlan[];

  private async appsAndPlans() {
    const org_id = await this.orgId();
    const body = await guarded(() =>
      this.raw.GET("/v1/containers", { params: { query: { org_id } } }),
    );
    this.plansMemo = body.plans;
    return body;
  }

  async getApp(appId: string): Promise<ContainerApp> {
    return guarded(() =>
      this.raw.GET("/v1/containers/{app_id}", { params: { path: { app_id: appId } } }),
    );
  }

  async deploy(appId: string, image: string, idempotencyKey: string): Promise<ContainerRelease> {
    return guarded(() =>
      this.raw.POST("/v1/containers/{app_id}/deploy", {
        params: { path: { app_id: appId } },
        headers: { "Idempotency-Key": idempotencyKey },
        body: { image: image.trim() },
      }),
    );
  }

  async releases(appId: string): Promise<ContainerRelease[]> {
    const body = await guarded(() =>
      this.raw.GET("/v1/containers/{app_id}/releases", { params: { path: { app_id: appId } } }),
    );
    return body.results;
  }

  async rollback(
    appId: string,
    release: number,
    idempotencyKey: string,
  ): Promise<ContainerRelease> {
    return guarded(() =>
      this.raw.POST("/v1/containers/{app_id}/rollback", {
        params: { path: { app_id: appId } },
        headers: { "Idempotency-Key": idempotencyKey },
        body: { release },
      }),
    );
  }

  /** Change an app's settings. `env` and `custom_domains` REPLACE what is there: send the lot. */
  async updateApp(appId: string, changes: ContainerAppUpdate): Promise<ContainerApp> {
    return guarded(() =>
      this.raw.PATCH("/v1/containers/{app_id}", {
        params: { path: { app_id: appId } },
        body: changes,
      }),
    );
  }

  /** Write-only secrets: the app keeps their names, no call ever returns a value. */
  async setSecrets(
    appId: string,
    change: { set?: Record<string, string>; remove?: string[] },
    idempotencyKey: string,
  ): Promise<ContainerApp> {
    return guarded(() =>
      this.raw.PUT("/v1/containers/{app_id}/secrets", {
        params: { path: { app_id: appId } },
        headers: { "Idempotency-Key": idempotencyKey },
        body: change,
      }),
    );
  }

  /** An app's builds, newest first, without their logs. */
  async builds(appId: string): Promise<ContainerBuild[]> {
    const body = await guarded(() =>
      this.raw.GET("/v1/containers/{app_id}/builds", { params: { path: { app_id: appId } } }),
    );
    return [...body.results].sort((a, b) => b.number - a.number);
  }

  /** One build with the last lines of its log (`log_tail`), which grow while it runs. */
  async build(appId: string, buildId: string): Promise<ContainerBuild> {
    return guarded(() =>
      this.raw.GET("/v1/containers/{app_id}/builds/{build_id}", {
        params: { path: { app_id: appId, build_id: buildId } },
      }),
    );
  }

  async logs(appId: string, lines = 200, previous = false): Promise<ContainerLogs> {
    return guarded(() =>
      this.raw.GET("/v1/containers/{app_id}/logs", {
        params: { path: { app_id: appId }, query: { lines, previous } },
      }),
    );
  }
}

/** `name@sha256:<64 hex>`: the only form the deploy endpoint takes (IMAGE_NOT_PINNED otherwise). */
export function isPinned(image: string): boolean {
  return /@sha256:[a-f0-9]{64}$/.test(image.trim());
}

/** Split an image reference into registry, repository and tag, with Docker Hub's defaults. */
export function parseImage(image: string): { registry: string; repository: string; tag: string } {
  let rest = image.trim();
  let registry = "registry-1.docker.io";
  const slash = rest.indexOf("/");
  const first = slash > 0 ? rest.slice(0, slash) : "";
  if (first && (first.includes(".") || first.includes(":") || first === "localhost")) {
    registry = first === "docker.io" ? "registry-1.docker.io" : first;
    rest = rest.slice(slash + 1);
  }
  const at = rest.lastIndexOf(":");
  const tag = at > rest.lastIndexOf("/") ? rest.slice(at + 1) : "latest";
  let repository = at > rest.lastIndexOf("/") ? rest.slice(0, at) : rest;
  if (registry === "registry-1.docker.io" && !repository.includes("/"))
    repository = `library/${repository}`;
  return { registry, repository, tag };
}

const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/**
 * Turn `name:tag` into `name@sha256:…` by asking the image's registry (anonymous pull token, the
 * flow every public registry speaks: a 401 names its token realm in `WWW-Authenticate`). A private
 * image cannot be resolved this way; the caller then asks the person for the digest.
 */
export async function resolveDigest(
  image: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<string> {
  const ref = image.trim();
  if (isPinned(ref)) return ref;
  const { registry, repository, tag } = parseImage(ref.split("@")[0]);
  const url = `https://${registry}/v2/${repository}/manifests/${tag}`;
  let res = await fetchImpl(url, { method: "HEAD", headers: { Accept: MANIFEST_TYPES } });
  if (res.status === 401) {
    const challenge = res.headers.get("www-authenticate") || "";
    const params = Object.fromEntries(
      [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
    );
    if (!params.realm) throw new Error(`registry ${registry} asked for credentials`);
    const tokenUrl = new URL(params.realm);
    if (params.service) tokenUrl.searchParams.set("service", params.service);
    tokenUrl.searchParams.set("scope", params.scope || `repository:${repository}:pull`);
    const tokRes = await fetchImpl(tokenUrl.toString());
    if (!tokRes.ok)
      throw new Error(`registry ${registry} refused an anonymous pull token (${tokRes.status})`);
    const tok = (await tokRes.json()) as { token?: string; access_token?: string };
    res = await fetchImpl(url, {
      method: "HEAD",
      headers: {
        Accept: MANIFEST_TYPES,
        Authorization: `Bearer ${tok.token || tok.access_token || ""}`,
      },
    });
  }
  const digest = res.headers.get("docker-content-digest");
  if (!res.ok || !digest || !/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new Error(`could not find ${repository}:${tag} on ${registry} (HTTP ${res.status})`);
  }
  const name = ref.split("@")[0];
  const at = name.lastIndexOf(":");
  const bare = at > name.lastIndexOf("/") ? name.slice(0, at) : name;
  return `${bare}@${digest}`;
}

/** The address a person opens: a custom domain when the app has one, otherwise its own host. */
export function liveUrl(app: Pick<ContainerApp, "host" | "custom_domains">): string {
  const domain = app.custom_domains?.find((d) => typeof d === "string" && d.trim());
  return `https://${(domain ?? app.host).trim()}`;
}

export function siteUrl(site: Pick<Site, "primary_domain">): string {
  return `https://${site.primary_domain.trim()}`;
}

/** Logs from every pod, newest pod last, each block headed by its pod name. */
export function formatLogs(logs: ContainerLogs): string {
  if (!logs.pods.length) return "";
  return logs.pods
    .map(
      (p) =>
        `── ${p.pod}${p.ready ? "" : " (not ready)"}${p.restarts ? ` · restarts ${p.restarts}` : ""}\n${p.text}`,
    )
    .join("\n\n");
}

export function buildInProgress(status: string): boolean {
  return status === "queued" || status === "building";
}

/** Where a build came from: `github.com/you/app@main`, or nothing for an uploaded folder. */
export function buildSource(b: Pick<ContainerBuild, "git_url" | "git_ref">): string {
  if (!b.git_url || b.git_url.startsWith("upload:")) return "";
  const repo = b.git_url.replace(/^https?:\/\//, "").replace(/\.git$/, "");
  return b.git_ref ? `${repo}@${b.git_ref}` : repo;
}

/** A build's page in the output panel: what it is, why it failed, then its log. */
export function formatBuildLog(
  b: ContainerBuild,
  app: string,
  status: string,
  noLog: string,
): string {
  const head = [`── ${app} #${b.number}: ${status}`];
  const source = buildSource(b);
  if (source) head.push(source);
  if (b.detail) head.push(b.detail);
  return `${head.join("\n")}\n\n${b.log_tail?.trimEnd() || noLog}\n`;
}

/** Why a new variable cannot have this name (the engine refuses the same three). */
export function envNameProblem(
  name: string,
  taken: readonly string[] = [],
): "shape" | "reserved" | "taken" | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return "shape";
  if (name === "PORT") return "reserved";
  return taken.includes(name) ? "taken" : undefined;
}

export function isDomainName(value: string): boolean {
  const v = value.trim();
  return (
    v.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(v)
  );
}

export function addDomain(current: readonly string[], domain: string): string[] {
  return [...new Set([...current, domain.trim().toLowerCase()])];
}

/** A release a person may roll back TO: not the current one, and one that actually ran. */
/**
 * What the editor's status bar says about the linked app (ZDGROW-08): its live state, the last
 * deploy (the newest release, whatever became of it), what its plan costs a month, and the
 * release a one-click roll back returns to (the newest earlier release that did not fail).
 */
export interface StatusSummary {
  app: ContainerApp;
  lastRelease?: ContainerRelease;
  /** Absent when the app's plan is not in the catalogue: a price is never guessed. */
  monthly?: { minor: number; currency: string };
  rollbackTo?: ContainerRelease;
}

export function statusSummary(
  app: ContainerApp,
  releases: ContainerRelease[],
  plans: ContainerPlan[],
): StatusSummary {
  const out: StatusSummary = { app };
  const newest = [...releases].sort((a, b) => b.number - a.number)[0];
  if (newest) out.lastRelease = newest;
  const plan = plans.find((p) => p.code === app.plan);
  if (plan) out.monthly = { minor: plan.price_minor, currency: plan.currency };
  const target = rollbackTargets(releases, app.current_release)[0];
  if (target) out.rollbackTo = target;
  return out;
}

/** Money from integer minor units (never a float in transit), in the editor's language. */
export function formatMoney(minor: number, currency: string, locale = "en"): string {
  const fmt = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
  return fmt.format(minor / 10 ** digits);
}

/** "3 hours ago" in the editor's language, from an ISO time. */
export function timeAgo(iso: string, now: Date, locale = "en"): string {
  const seconds = Math.round((new Date(iso).getTime() - now.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return rtf.format(seconds, "second");
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(seconds / 86400), "day");
  return rtf.format(Math.round(seconds / (86400 * 30)), "month");
}

export function rollbackTargets(
  releases: ContainerRelease[],
  current: number | null | undefined,
): ContainerRelease[] {
  return releases
    .filter(
      (r) =>
        r.number !== current && r.status !== "failed" && r.detail !== "superseded before it ran",
    )
    .sort((a, b) => b.number - a.number);
}

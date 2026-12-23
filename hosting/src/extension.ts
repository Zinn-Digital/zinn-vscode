/**
 * Zinn Hosting for VS Code (and every editor that installs from Open VSX: Cursor, Windsurf,
 * VSCodium, Kiro, Trae). The free hosting companion to "Zinn Deploy" (integrations/vscode),
 * listed separately because marketplace search is its own discovery channel (owner 2026-12-23).
 *
 * - Registers the Zinn MCP server with the editor's AI (sites, DNS, backups, logs, billing tools).
 *   With no token stored the editor signs in through our OAuth 2.1 server in the browser.
 * - An activity-bar view of the organisation's hosted sites, from the public REST API with a
 *   per-organisation API key kept in SecretStorage (never in settings.json).
 * - Per site: open it, open its panel in the dashboard, purge its cache, list and download backups.
 *
 * The REST client is the Deploy extension's (`../../src/api`), bundled in by esbuild, so the
 * two extensions can never disagree about the API. Every user-facing string goes through
 * `vscode.l10n.t` (bundles in `l10n/`, manifest strings in `package.nls*.json`).
 */
import * as vscode from "vscode";

import {
  ApiFailure,
  failureKind,
  looksLikeApiKey,
  looksLikeMcpToken,
  siteUrl,
  ZinnClient,
  type Site,
} from "../../src/api";

export const SECRET_API_KEY = "zinnHosting.apiKey";
export const SECRET_MCP_TOKEN = "zinnHosting.mcpToken";

interface Config {
  apiUrl: string;
  dashboardUrl: string;
  organizationId: string;
}

function config(): Config {
  const c = vscode.workspace.getConfiguration("zinnHosting");
  return {
    apiUrl: (c.get<string>("apiUrl") || "https://api.zinndigital.com").replace(/\/+$/, ""),
    dashboardUrl: (c.get<string>("dashboardUrl") || "https://app.zinndigital.com").replace(
      /\/+$/,
      "",
    ),
    organizationId: c.get<string>("organizationId") || "",
  };
}

/** What a failed call means to the person, never a raw status line. */
export function failureMessage(err: unknown): string {
  if (err instanceof ApiFailure) {
    if (err.kind === "auth")
      return vscode.l10n.t("Zinn did not accept the API key. Sign in again.");
    if (err.kind === "forbidden")
      return vscode.l10n.t("This API key may not do that. Check its permissions in the dashboard.");
    if (err.kind === "network")
      return vscode.l10n.t("Could not reach Zinn. Check your connection and try again.");
    return vscode.l10n.t("Zinn could not do that: {0}", err.message);
  }
  return vscode.l10n.t(
    "Zinn could not do that: {0}",
    err instanceof Error ? err.message : String(err),
  );
}

/** The dashboard page for one site. */
export function sitePanelUrl(dashboardUrl: string, site: Pick<Site, "id">): string {
  return `${dashboardUrl}/sites/${encodeURIComponent(site.id)}`;
}

export function formatBytes(n: number | null | undefined): string {
  if (!n || n < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

class SiteItem extends vscode.TreeItem {
  constructor(readonly site: Site) {
    super(site.primary_domain || site.id, vscode.TreeItemCollapsibleState.None);
    this.description = String(site.status ?? "");
    this.contextValue = "zinnHostingSite";
    this.iconPath = new vscode.ThemeIcon("globe");
    this.tooltip = siteUrl(site);
  }
}

class SitesProvider implements vscode.TreeDataProvider<SiteItem> {
  readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly client: () => Promise<ZinnClient | undefined>) {}
  getTreeItem(item: SiteItem): vscode.TreeItem {
    return item;
  }
  async getChildren(): Promise<SiteItem[]> {
    const c = await this.client();
    if (!c) return [];
    try {
      return (await c.listSites()).map((s) => new SiteItem(s));
    } catch (err) {
      void vscode.window.showErrorMessage(failureMessage(err));
      return [];
    }
  }
}

export function activate(ctx: vscode.ExtensionContext): void {
  const mcpChanged = new vscode.EventEmitter<void>();
  const client = async (): Promise<ZinnClient | undefined> => {
    const apiKey = await ctx.secrets.get(SECRET_API_KEY);
    if (!apiKey) return undefined;
    const c = config();
    return new ZinnClient({
      baseUrl: c.apiUrl,
      apiKey,
      ...(c.organizationId ? { organizationId: c.organizationId } : {}),
      userAgent: `zinn-hosting-vscode/${String(ctx.extension.packageJSON.version)}`,
    });
  };
  const sites = new SitesProvider(client);
  ctx.subscriptions.push(vscode.window.registerTreeDataProvider("zinnHosting.sites", sites));

  const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
  if (lm && typeof lm.registerMcpServerDefinitionProvider === "function") {
    ctx.subscriptions.push(
      lm.registerMcpServerDefinitionProvider("zinnHosting.mcp", {
        onDidChangeMcpServerDefinitions: mcpChanged.event,
        provideMcpServerDefinitions: async () => {
          const token = await ctx.secrets.get(SECRET_MCP_TOKEN);
          const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
          return [
            new vscode.McpHttpServerDefinition(
              "Zinn Hosting",
              vscode.Uri.parse(`${config().apiUrl}/v1/mcp`),
              headers,
              ctx.extension.packageJSON.version as string,
            ),
          ];
        },
      }),
    );
  }

  const pickSite = async (arg?: SiteItem): Promise<Site | undefined> => {
    if (arg instanceof SiteItem) return arg.site;
    const c = await client();
    if (!c) {
      void vscode.window.showWarningMessage(vscode.l10n.t("Sign in to Zinn Hosting first."));
      return undefined;
    }
    const list = await c.listSites();
    const pick = await vscode.window.showQuickPick(
      list.map((s) => ({ label: s.primary_domain || s.id, site: s })),
      { placeHolder: vscode.l10n.t("Choose a site") },
    );
    return pick?.site;
  };

  const run = (id: string, fn: (arg?: SiteItem) => Promise<void>) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (arg?: SiteItem) => {
        try {
          await fn(arg);
        } catch (err) {
          void vscode.window.showErrorMessage(failureMessage(err));
        }
      }),
    );

  run("zinnHosting.signIn", async () => {
    const key = await vscode.window.showInputBox({
      prompt: vscode.l10n.t("Paste an API key from {0}/settings/api-keys", config().dashboardUrl),
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) =>
        !v || looksLikeApiKey(v) ? undefined : vscode.l10n.t("That is not a Zinn API key."),
    });
    if (!key) return;
    const c = config();
    const who = await new ZinnClient({ baseUrl: c.apiUrl, apiKey: key }).currentKey();
    await ctx.secrets.store(SECRET_API_KEY, key.trim());
    sites.changed.fire();
    void vscode.window.showInformationMessage(
      vscode.l10n.t("Signed in to Zinn Hosting ({0}).", String(who.name ?? who.id)),
    );
  });
  run("zinnHosting.signOut", async () => {
    await ctx.secrets.delete(SECRET_API_KEY);
    await ctx.secrets.delete(SECRET_MCP_TOKEN);
    sites.changed.fire();
    mcpChanged.fire();
  });
  run("zinnHosting.setMcpToken", async () => {
    const token = await vscode.window.showInputBox({
      prompt: vscode.l10n.t(
        "Paste an MCP token from {0}/ai-tools (zmcp_live_…). Leave it empty to sign in through the browser instead.",
        config().dashboardUrl,
      ),
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) =>
        !v || looksLikeMcpToken(v)
          ? undefined
          : vscode.l10n.t("That is not a Zinn MCP token (zmcp_live_…)."),
    });
    if (token === undefined) return;
    if (token) await ctx.secrets.store(SECRET_MCP_TOKEN, token.trim());
    else await ctx.secrets.delete(SECRET_MCP_TOKEN);
    mcpChanged.fire();
  });
  run("zinnHosting.refresh", async () => sites.changed.fire());
  run("zinnHosting.openSite", async (arg) => {
    const s = await pickSite(arg);
    if (s) await vscode.env.openExternal(vscode.Uri.parse(siteUrl(s)));
  });
  run("zinnHosting.openPanel", async (arg) => {
    const s = await pickSite(arg);
    if (s) await vscode.env.openExternal(vscode.Uri.parse(sitePanelUrl(config().dashboardUrl, s)));
  });
  run("zinnHosting.purgeCache", async (arg) => {
    const s = await pickSite(arg);
    const c = await client();
    if (!s || !c) return;
    const res = await c.raw.POST("/v1/sites/{siteId}/cache/purge", {
      params: { path: { siteId: s.id } },
      body: {},
    });
    if (!res.response.ok)
      throw new ApiFailure(
        failureKind(res.response.status),
        res.response.status,
        res.response.statusText,
      );
    void vscode.window.showInformationMessage(
      vscode.l10n.t("Cache purged for {0}.", s.primary_domain || s.id),
    );
  });
  run("zinnHosting.backups", async (arg) => {
    const s = await pickSite(arg);
    const c = await client();
    if (!s || !c) return;
    const res = await c.raw.GET("/v1/sites/{siteId}/backups", {
      params: { path: { siteId: s.id } },
    });
    if (!res.response.ok || !res.data)
      throw new ApiFailure(
        failureKind(res.response.status),
        res.response.status,
        res.response.statusText,
      );
    const items = res.data.backups.map((b) => ({
      label: String(b.created_at ?? b.id),
      description: `${String(b.status)} · ${formatBytes(b.size_bytes)}`,
      backup: b,
    }));
    if (!items.length) {
      void vscode.window.showInformationMessage(vscode.l10n.t("No backups yet for this site."));
      return;
    }
    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: vscode.l10n.t("Choose a backup to download"),
    });
    if (!pick) return;
    const grant = await c.raw.POST("/v1/sites/{siteId}/backups/{backupId}/download", {
      params: { path: { siteId: s.id, backupId: pick.backup.id } },
    });
    if (!grant.response.ok || !grant.data)
      throw new ApiFailure(
        failureKind(grant.response.status),
        grant.response.status,
        grant.response.statusText,
      );
    if (!("url" in grant.data)) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "The backup is being prepared. Try again in {0} seconds.",
          String(grant.data.retry_after_seconds),
        ),
      );
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(grant.data.url));
  });
}

export function deactivate(): void {}

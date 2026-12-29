/**
 * Zinn Digital® for VS Code (and every editor that installs from Open VSX: Cursor, Windsurf,
 * VSCodium, Kiro, Trae).
 *
 * - Registers the Zinn MCP server with the editor's AI (MCP server-definition API). With no token
 *   stored, the editor signs in through our OAuth 2.1 server in the browser; with a `zmcp_` token
 *   stored (Zinn: Set MCP token) it sends that instead.
 * - An activity-bar view of the organisation's apps and sites, from the public REST API with a
 *   per-organisation API key kept in VS Code SecretStorage (never in settings.json).
 * - Environment, Domains and Builds panels for the selected app (`panels.ts`).
 * - Deploy, roll back, logs and the live URL for a Zinn® Deploy app, and a status-bar item for the
 *   app this workspace is linked to.
 *
 * Every user-facing string goes through `vscode.l10n.t` (bundles in `l10n/`, manifest strings in
 * `package.nls*.json`).
 */
import * as vscode from "vscode";

import {
  ApiFailure,
  formatLogs,
  formatMoney,
  statusSummary,
  timeAgo,
  type StatusSummary,
  liveUrl,
  looksLikeApiKey,
  looksLikeMcpToken,
  resolveDigest,
  rollbackTargets,
  siteUrl,
  ZinnClient,
  type ContainerApp,
  type Site,
} from "./api";
import { registerWithCursor } from "./cursor";
import { registerPanels } from "./panels";
import { refusalText } from "./refusals";
import { statusWord } from "./status";

export const SECRET_API_KEY = "zinn.apiKey";
export const SECRET_MCP_TOKEN = "zinn.mcpToken";
const LINKED_APP = "zinn.linkedApp";

function config() {
  const c = vscode.workspace.getConfiguration("zinn");
  return {
    apiUrl: (c.get<string>("apiUrl") || "https://api.zinndigital.com").replace(/\/+$/, ""),
    dashboardUrl: (c.get<string>("dashboardUrl") || "https://app.zinndigital.com").replace(
      /\/+$/,
      "",
    ),
    organizationId: (c.get<string>("organizationId") || "").trim(),
  };
}

export function describeFailure(err: unknown): string {
  if (err instanceof ApiFailure) {
    const why = refusalText(err.refusal, vscode.env.language) ?? err.message;
    switch (err.kind) {
      case "auth":
        return vscode.l10n.t(
          "Your Zinn API key was not accepted. Run “Zinn: Sign in with an API key” with a current key.",
        );
      case "forbidden":
        return vscode.l10n.t("Your API key does not have permission for this: {0}", why);
      case "payment":
        return vscode.l10n.t("This needs a paid plan or a payment first: {0}", why);
      case "not_found":
        return vscode.l10n.t(
          "Not found. It may have been deleted, or it belongs to another organisation.",
        );
      case "network":
        return vscode.l10n.t("Could not reach the Zinn API: {0}", err.message);
      default:
        return vscode.l10n.t("The Zinn API answered with an error: {0}", why);
    }
  }
  return err instanceof Error ? err.message : String(err);
}

class Session {
  private client: ZinnClient | undefined;
  readonly changed = new vscode.EventEmitter<void>();

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  async apiClient(): Promise<ZinnClient | undefined> {
    if (this.client) return this.client;
    const key = await this.ctx.secrets.get(SECRET_API_KEY);
    if (!key) return undefined;
    const c = config();
    const userAgent = `zinn-vscode/${this.ctx.extension.packageJSON.version as string}`;
    let organizationId = c.organizationId;
    if (!organizationId) {
      // Act for the key's own organisation unless the setting names a client organisation:
      // a key also reaches its sub-accounts, and an app list asked for "all of them" is empty.
      organizationId = (
        await new ZinnClient({ baseUrl: c.apiUrl, apiKey: key, userAgent }).currentKey()
      ).org_id;
    }
    this.client = new ZinnClient({ baseUrl: c.apiUrl, apiKey: key, organizationId, userAgent });
    return this.client;
  }

  reset(): void {
    this.client = undefined;
  }

  async signedIn(): Promise<boolean> {
    return Boolean(await this.ctx.secrets.get(SECRET_API_KEY));
  }
}

type Node =
  | { kind: "app"; app: ContainerApp }
  | { kind: "site"; site: Site }
  | { kind: "message"; text: string };

class ListProvider implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  cache: Node[] = [];

  constructor(
    private readonly session: Session,
    private readonly which: "apps" | "sites",
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === "message") {
      const item = new vscode.TreeItem(node.text);
      item.iconPath = new vscode.ThemeIcon("info");
      return item;
    }
    if (node.kind === "app") {
      const a = node.app;
      const item = new vscode.TreeItem(a.name);
      item.id = `app:${a.id}`;
      item.description = `${statusWord(a.status)}${a.current_release ? ` · r${a.current_release}` : ""}`;
      item.tooltip = `${liveUrl(a)}\n${a.status_detail || statusWord(a.status)}`;
      item.contextValue = "zinnApp";
      item.iconPath = new vscode.ThemeIcon(
        a.status === "running"
          ? "pass"
          : a.status === "failed"
            ? "error"
            : a.status === "deploying"
              ? "sync"
              : "circle-outline",
      );
      return item;
    }
    const s = node.site;
    const item = new vscode.TreeItem(s.primary_domain);
    item.id = `site:${s.id}`;
    item.description = `${statusWord(s.status)} · ${s.stack_type}`;
    item.tooltip = siteUrl(s);
    item.contextValue = "zinnSite";
    item.iconPath = new vscode.ThemeIcon(s.status === "active" ? "globe" : "warning");
    return item;
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (node) return [];
    const client = await this.session.apiClient();
    if (!client) {
      this.cache = [];
      return [];
    }
    try {
      if (this.which === "apps") {
        const apps = await client.listApps();
        this.cache = apps.map((app) => ({ kind: "app", app }) as Node);
        return this.cache.length
          ? this.cache
          : [{ kind: "message", text: vscode.l10n.t("No apps yet. Create one on Zinn® Deploy.") }];
      }
      const sites = await client.listSites();
      this.cache = sites.map((site) => ({ kind: "site", site }) as Node);
      return this.cache.length
        ? this.cache
        : [{ kind: "message", text: vscode.l10n.t("No sites in this organisation yet.") }];
    } catch (err) {
      return [{ kind: "message", text: describeFailure(err) }];
    }
  }
}

function newIdempotencyKey(): string {
  return `vscode-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function activate(ctx: vscode.ExtensionContext) {
  const session = new Session(ctx);
  const apps = new ListProvider(session, "apps");
  const sites = new ListProvider(session, "sites");
  const out = vscode.window.createOutputChannel("Zinn Digital");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "zinn.statusMenu";
  ctx.subscriptions.push(out, status);
  // ZDGROW-08: what the status bar last showed, so its menu acts on exactly that.
  let shown: StatusSummary | undefined;

  const syncContext = async () => {
    await vscode.commands.executeCommand("setContext", "zinn.signedIn", await session.signedIn());
  };

  const refreshStatus = async () => {
    const linked = ctx.workspaceState.get<string>(LINKED_APP);
    const client = await session.apiClient();
    if (!linked || !client) {
      shown = undefined;
      status.hide();
      return;
    }
    try {
      const app = await client.getApp(linked);
      const [releases, plans] = await Promise.all([
        client.releases(app.id).catch(() => []),
        client.plans().catch(() => []),
      ]);
      shown = statusSummary(app, releases, plans);
      const lang = vscode.env.language || "en";
      const parts = [`$(rocket) ${app.name}: ${statusWord(app.status)}`];
      if (shown.lastRelease)
        parts.push(
          `r${shown.lastRelease.number} ${timeAgo(shown.lastRelease.created_at, new Date(), lang)}`,
        );
      if (shown.monthly)
        parts.push(
          shown.monthly.minor === 0
            ? vscode.l10n.t("free")
            : vscode.l10n.t(
                "{0}/mo",
                formatMoney(shown.monthly.minor, shown.monthly.currency, lang),
              ),
        );
      status.text = parts.join(" · ");
      const tip = new vscode.MarkdownString(undefined, true);
      tip.isTrusted = { enabledCommands: ["zinn.openLive", "zinn.rollbackPrevious", "zinn.logs"] };
      tip.appendMarkdown(`**${app.name}**: ${statusWord(app.status)}\n\n`);
      if (shown.lastRelease)
        tip.appendMarkdown(
          vscode.l10n.t(
            "Last deploy: release {0}, {1} ({2})",
            String(shown.lastRelease.number),
            statusWord(shown.lastRelease.status),
            timeAgo(shown.lastRelease.created_at, new Date(), lang),
          ) + "\n\n",
        );
      if (shown.monthly)
        tip.appendMarkdown(
          vscode.l10n.t(
            "Plan cost this month: {0}",
            formatMoney(shown.monthly.minor, shown.monthly.currency, lang),
          ) + "\n\n",
        );
      tip.appendMarkdown(`[${vscode.l10n.t("Open {0}", liveUrl(app))}](command:zinn.openLive)`);
      if (shown.rollbackTo)
        tip.appendMarkdown(
          ` · [${vscode.l10n.t("Roll back to release {0}", String(shown.rollbackTo.number))}](command:zinn.rollbackPrevious)`,
        );
      tip.appendMarkdown(` · [${vscode.l10n.t("Logs")}](command:zinn.logs)`);
      status.tooltip = tip;
      status.show();
    } catch {
      shown = undefined;
      status.hide();
    }
  };
  // Keep the bar current while the editor is open (one light read a minute, only when linked).
  const ticker = setInterval(() => void refreshStatus(), 60_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(ticker) });

  const appsView = vscode.window.createTreeView("zinn.apps", { treeDataProvider: apps });

  const refreshAll = () => {
    session.reset();
    apps.refresh();
    sites.refresh();
    late.panels?.refresh();
    void refreshStatus();
    void syncContext();
  };
  // Set once the commands' shared helpers below exist.
  const late: { panels?: ReturnType<typeof registerPanels> } = {};

  ctx.subscriptions.push(
    appsView,
    // Selecting an app points the Environment, Domains and Builds panels at it.
    appsView.onDidChangeSelection((e) => {
      const node = e.selection[0];
      if (node?.kind === "app") void late.panels?.select(node.app);
    }),
    vscode.window.registerTreeDataProvider("zinn.sites", sites),
    ctx.secrets.onDidChange((e) => {
      if (e.key === SECRET_API_KEY) refreshAll();
      if (e.key === SECRET_MCP_TOKEN) session.changed.fire();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("zinn")) {
        refreshAll();
        session.changed.fire();
      }
    }),
  );

  // ── MCP: register the Zinn server with the editor's AI ──────────────────────────────
  // Cursor first: it has the VS Code call too, but there it does nothing (see ./cursor).
  const cursor = registerWithCursor(
    async () => ({
      url: `${config().apiUrl}/v1/mcp`,
      token: await ctx.secrets.get(SECRET_MCP_TOKEN),
    }),
    session.changed.event,
    (message) => out.appendLine(message),
  );
  const lm = (vscode as unknown as { lm?: typeof vscode.lm }).lm;
  if (cursor) {
    ctx.subscriptions.push(cursor);
  } else if (lm && typeof lm.registerMcpServerDefinitionProvider === "function") {
    ctx.subscriptions.push(
      lm.registerMcpServerDefinitionProvider("zinn.mcp", {
        onDidChangeMcpServerDefinitions: session.changed.event,
        provideMcpServerDefinitions: async () => {
          const token = await ctx.secrets.get(SECRET_MCP_TOKEN);
          const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
          return [
            new vscode.McpHttpServerDefinition(
              "Zinn Digital",
              vscode.Uri.parse(`${config().apiUrl}/v1/mcp`),
              headers,
              ctx.extension.packageJSON.version as string,
            ),
          ];
        },
      }),
    );
  }

  const pickApp = async (arg?: Node): Promise<ContainerApp | undefined> => {
    if (arg && arg.kind === "app") return arg.app;
    const client = await session.apiClient();
    if (!client) {
      void vscode.window.showWarningMessage(vscode.l10n.t("Sign in to Zinn first."));
      return undefined;
    }
    const linked = ctx.workspaceState.get<string>(LINKED_APP);
    const list = await client.listApps();
    if (linked) {
      const hit = list.find((a) => a.id === linked);
      if (hit && !arg) return hit;
    }
    if (!list.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("No apps yet. Create one on Zinn® Deploy."),
      );
      return undefined;
    }
    const chosen = await vscode.window.showQuickPick(
      list.map((a) => ({
        label: a.name,
        description: `${statusWord(a.status)} · ${liveUrl(a)}`,
        app: a,
      })),
      { placeHolder: vscode.l10n.t("Choose an app") },
    );
    return chosen?.app;
  };

  const run = (name: string, fn: (...args: never[]) => Promise<unknown>) =>
    vscode.commands.registerCommand(name, async (...args: never[]) => {
      try {
        return await fn(...args);
      } catch (err) {
        void vscode.window.showErrorMessage(describeFailure(err));
        return undefined;
      }
    });

  ctx.subscriptions.push(
    // A key may also be passed in (`executeCommand("zinn.signIn", key)`) by automation and tests.
    run("zinn.signIn", async (keyArg?: string) => {
      if (keyArg !== undefined && !looksLikeApiKey(keyArg)) return false;
      const key =
        keyArg ??
        (await vscode.window.showInputBox({
          title: vscode.l10n.t("Sign in to Zinn Digital"),
          prompt: vscode.l10n.t(
            "Paste an API key from {0}/api-keys (it starts with zdk_live_).",
            config().dashboardUrl,
          ),
          password: true,
          ignoreFocusOut: true,
          validateInput: (v) =>
            looksLikeApiKey(v)
              ? undefined
              : vscode.l10n.t("That is not a Zinn API key (zdk_live_… or zdk_test_…)."),
        }));
      if (!key) return false;
      const probe = new ZinnClient({ baseUrl: config().apiUrl, apiKey: key });
      await probe.currentKey();
      await ctx.secrets.store(SECRET_API_KEY, key.trim());
      refreshAll();
      void vscode.window.showInformationMessage(vscode.l10n.t("Signed in to Zinn Digital."));
      return true;
    }),
    run("zinn.signOut", async () => {
      await ctx.secrets.delete(SECRET_API_KEY);
      await ctx.secrets.delete(SECRET_MCP_TOKEN);
      refreshAll();
      session.changed.fire();
      void vscode.window.showInformationMessage(
        vscode.l10n.t("Signed out. Your keys were removed from this editor."),
      );
    }),
    run("zinn.setMcpToken", async () => {
      const token = await vscode.window.showInputBox({
        title: vscode.l10n.t("Zinn MCP token"),
        prompt: vscode.l10n.t(
          "Paste an MCP token from {0}/ai-tools (zmcp_live_…). Leave it empty to sign in through the browser instead.",
          config().dashboardUrl,
        ),
        password: true,
        ignoreFocusOut: true,
        validateInput: (v) =>
          !v.trim() || looksLikeMcpToken(v)
            ? undefined
            : vscode.l10n.t("That is not a Zinn MCP token (zmcp_live_…)."),
      });
      if (token === undefined) return;
      if (token.trim()) await ctx.secrets.store(SECRET_MCP_TOKEN, token.trim());
      else await ctx.secrets.delete(SECRET_MCP_TOKEN);
      session.changed.fire();
    }),
    run("zinn.refresh", async () => refreshAll()),
    run("zinn.openDashboard", async (arg?: Node) => {
      const base = config().dashboardUrl;
      const url =
        arg && arg.kind === "site"
          ? `${base}/sites/${arg.site.id}`
          : arg && arg.kind === "app"
            ? `${base}/deploy`
            : base;
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),
    run("zinn.openLive", async (arg?: Node) => {
      if (arg && arg.kind === "site")
        return vscode.env.openExternal(vscode.Uri.parse(siteUrl(arg.site)));
      const app = await pickApp(arg);
      if (app) await vscode.env.openExternal(vscode.Uri.parse(liveUrl(app)));
      return undefined;
    }),
    run("zinn.linkApp", async (arg?: Node) => {
      const app = await pickApp(arg ?? ({ kind: "message", text: "" } as Node));
      if (!app) return;
      await ctx.workspaceState.update(LINKED_APP, app.id);
      await refreshStatus();
      void vscode.window.showInformationMessage(
        vscode.l10n.t("This workspace now deploys to {0}.", app.name),
      );
    }),
    run("zinn.deploy", async (arg?: Node, imageArg?: string) => {
      const client = await session.apiClient();
      const app = await pickApp(arg);
      if (!client || !app) return undefined;
      const image =
        imageArg ??
        (await vscode.window.showInputBox({
          title: vscode.l10n.t("Deploy {0}", app.name),
          prompt: vscode.l10n.t(
            "The container image to run, for example ghcr.io/you/app:1.2.0 (a public tag is pinned to its digest for you)",
          ),
          ignoreFocusOut: true,
          validateInput: (v) =>
            v.trim() && !/\s/.test(v.trim())
              ? undefined
              : vscode.l10n.t("Enter an image reference."),
        }));
      if (!image) return undefined;
      const release = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t("Deploying {0}…", app.name),
        },
        async () => {
          // Every release names exactly what it runs: the API takes name@sha256:… only.
          let pinned: string;
          try {
            pinned = await resolveDigest(image);
          } catch (err) {
            throw new Error(
              vscode.l10n.t(
                "Could not pin {0} to a digest ({1}). For a private image, give it as name@sha256:….",
                image,
                err instanceof Error ? err.message : String(err),
              ),
            );
          }
          return client.deploy(app.id, pinned, newIdempotencyKey());
        },
      );
      out.appendLine(
        `[deploy] ${app.name} r${release.number} ${release.image} ${release.status} ${release.detail}`,
      );
      refreshAll();
      void vscode.window
        .showInformationMessage(
          vscode.l10n.t(
            "Release {0} of {1} is {2}.",
            String(release.number),
            app.name,
            statusWord(release.status),
          ),
          vscode.l10n.t("Open"),
          vscode.l10n.t("Logs"),
        )
        .then((choice) => {
          if (choice === vscode.l10n.t("Open"))
            void vscode.env.openExternal(vscode.Uri.parse(liveUrl(app)));
          if (choice === vscode.l10n.t("Logs"))
            void vscode.commands.executeCommand("zinn.logs", { kind: "app", app });
        });
      return release;
    }),
    run("zinn.rollback", async (arg?: Node, releaseArg?: number) => {
      const client = await session.apiClient();
      const app = await pickApp(arg);
      if (!client || !app) return undefined;
      let target = releaseArg;
      if (target === undefined) {
        const options = rollbackTargets(await client.releases(app.id), app.current_release);
        if (!options.length) {
          void vscode.window.showInformationMessage(
            vscode.l10n.t("There is no earlier release to roll back to."),
          );
          return undefined;
        }
        const chosen = await vscode.window.showQuickPick(
          options.map((r) => ({
            label: `r${r.number}`,
            description: r.image,
            detail: `${statusWord(r.status)} · ${r.created_at}`,
            n: r.number,
          })),
          { placeHolder: vscode.l10n.t("Roll {0} back to which release?", app.name) },
        );
        if (!chosen) return undefined;
        const ok = await vscode.window.showWarningMessage(
          vscode.l10n.t("Roll {0} back to release {1}?", app.name, String(chosen.n)),
          { modal: true },
          vscode.l10n.t("Roll back"),
        );
        if (ok !== vscode.l10n.t("Roll back")) return undefined;
        target = chosen.n;
      }
      const release = await client.rollback(app.id, target, newIdempotencyKey());
      out.appendLine(
        `[rollback] ${app.name} -> r${target}: new release r${release.number} ${release.status}`,
      );
      refreshAll();
      void vscode.window.showInformationMessage(
        vscode.l10n.t("{0} is rolling back to release {1}.", app.name, String(target)),
      );
      return release;
    }),
    run("zinn.logs", async (arg?: Node) => {
      const client = await session.apiClient();
      const app = await pickApp(arg);
      if (!client || !app) return undefined;
      const logs = await client.logs(app.id, 500);
      const text = formatLogs(logs);
      out.clear();
      out.appendLine(text || vscode.l10n.t("{0} has no log output yet.", app.name));
      out.show(true);
      return text;
    }),
    // ZDGROW-08: one click from the status bar back to the release before this one.
    run("zinn.rollbackPrevious", async () => {
      await refreshStatus();
      const s = shown;
      if (!s) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "Link this workspace to an app first (Zinn: Link this workspace to the app).",
          ),
        );
        return undefined;
      }
      if (!s.rollbackTo) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("There is no earlier release to roll back to."),
        );
        return undefined;
      }
      const ok = await vscode.window.showWarningMessage(
        vscode.l10n.t("Roll {0} back to release {1}?", s.app.name, String(s.rollbackTo.number)),
        { modal: true },
        vscode.l10n.t("Roll back"),
      );
      if (ok !== vscode.l10n.t("Roll back")) return undefined;
      return vscode.commands.executeCommand(
        "zinn.rollback",
        { kind: "app", app: s.app },
        s.rollbackTo.number,
      );
    }),
    run("zinn.statusMenu", async () => {
      await refreshStatus();
      const s = shown;
      if (!s) return undefined;
      const items: (vscode.QuickPickItem & { cmd: string })[] = [
        { label: `$(globe) ${vscode.l10n.t("Open {0}", liveUrl(s.app))}`, cmd: "zinn.openLive" },
        { label: `$(output) ${vscode.l10n.t("Logs")}`, cmd: "zinn.logs" },
        { label: `$(cloud-upload) ${vscode.l10n.t("Deploy {0}", s.app.name)}`, cmd: "zinn.deploy" },
      ];
      if (s.rollbackTo)
        items.splice(1, 0, {
          label: `$(history) ${vscode.l10n.t("Roll back to release {0}", String(s.rollbackTo.number))}`,
          description: s.rollbackTo.created_at,
          cmd: "zinn.rollbackPrevious",
        });
      const chosen = await vscode.window.showQuickPick(items, { placeHolder: s.app.name });
      if (!chosen) return undefined;
      const node = { kind: "app", app: s.app };
      return chosen.cmd === "zinn.rollbackPrevious"
        ? vscode.commands.executeCommand(chosen.cmd)
        : vscode.commands.executeCommand(chosen.cmd, node);
    }),
  );

  late.panels = registerPanels({
    ctx,
    client: () => session.apiClient(),
    linkedApp: () => ctx.workspaceState.get<string>(LINKED_APP),
    chooseApp: () => pickApp({ kind: "message", text: "" }),
    describeFailure,
    run,
    idempotencyKey: newIdempotencyKey,
    changed: () => {
      apps.refresh();
      void refreshStatus();
    },
  });

  void syncContext();
  void refreshStatus();

  // Exposed for the end-to-end test run (test/e2e), which drives a real VS Code.
  return { session, apps, sites, panels: late.panels };
}

export function deactivate() {}

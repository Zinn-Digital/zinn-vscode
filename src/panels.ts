/**
 * The Environment, Domains and Builds panels: the same jobs as `zinnector apps env`,
 * `zinnector apps domains` and `zinnector apps builds`, for one app at a time.
 *
 * The three views follow the app selected in the Apps view; with nothing selected they show the
 * app this workspace is linked to, or the only app there is. A secret's value is write-only at
 * the API, so the panel names it and never pretends to know what it holds.
 */
import * as vscode from "vscode";

import {
  addDomain,
  buildInProgress,
  buildSource,
  envNameProblem,
  formatBuildLog,
  isDomainName,
  timeAgo,
  type ContainerApp,
  type ContainerBuild,
  type ZinnClient,
} from "./api";

const PANEL_APP = "zinn.panelApp";
/** How often an unfinished build is read again. */
const FOLLOW_MS = 4_000;
const REFRESH_MS = 10_000;
/** A followed build's log survives this many failed reads in a row before it gives up. */
const MAX_MISSES = 5;

export type PanelNode =
  | { kind: "env"; app: ContainerApp; name: string; value?: string }
  | { kind: "domain"; app: ContainerApp; domain: string; builtIn: boolean }
  | { kind: "build"; app: ContainerApp; build: ContainerBuild }
  | { kind: "message"; text: string };

type PanelKind = "env" | "domains" | "builds";

export interface PanelDeps {
  ctx: vscode.ExtensionContext;
  client: () => Promise<ZinnClient | undefined>;
  linkedApp: () => string | undefined;
  /** Ask the person for an app (the same picker every other command uses). */
  chooseApp: () => Promise<ContainerApp | undefined>;
  describeFailure: (err: unknown) => string;
  run: (name: string, fn: (...args: never[]) => Promise<unknown>) => vscode.Disposable;
  idempotencyKey: () => string;
  /** Something changed on the app: the other views and the status bar read it again. */
  changed: () => void;
}

class PanelProvider implements vscode.TreeDataProvider<PanelNode> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  view: vscode.TreeView<PanelNode> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly which: PanelKind,
    private readonly target: () => Promise<ContainerApp | undefined>,
    private readonly deps: PanelDeps,
  ) {}

  refresh(): void {
    this.emitter.fire();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  getTreeItem(node: PanelNode): vscode.TreeItem {
    if (node.kind === "message") {
      const item = new vscode.TreeItem(node.text);
      item.iconPath = new vscode.ThemeIcon("info");
      return item;
    }
    if (node.kind === "env") {
      const secret = node.value === undefined;
      const item = new vscode.TreeItem(node.name);
      item.id = `env:${node.app.id}:${node.name}`;
      item.description = secret ? vscode.l10n.t("secret") : node.value;
      item.tooltip = secret
        ? vscode.l10n.t("{0} is a secret: its value is never shown again.", node.name)
        : `${node.name}=${node.value}`;
      item.contextValue = secret ? "zinnSecret" : "zinnVariable";
      item.iconPath = new vscode.ThemeIcon(secret ? "lock" : "symbol-variable");
      return item;
    }
    if (node.kind === "domain") {
      const item = new vscode.TreeItem(node.domain);
      item.id = `domain:${node.app.id}:${node.domain}`;
      item.description = node.builtIn ? vscode.l10n.t("built-in address") : "";
      item.tooltip = node.builtIn
        ? `https://${node.domain}`
        : vscode.l10n.t("Point a CNAME record for {0} at {1}.", node.domain, node.app.host);
      item.contextValue = node.builtIn ? "zinnBuiltInDomain" : "zinnDomain";
      item.iconPath = new vscode.ThemeIcon(node.builtIn ? "home" : "globe");
      return item;
    }
    const b = node.build;
    const item = new vscode.TreeItem(`#${b.number} ${buildStatus(b.status)}`);
    item.id = `build:${b.id}`;
    item.description = [
      buildSource(b),
      b.release ? `r${b.release}` : "",
      timeAgo(b.created_at, new Date(), vscode.env.language || "en"),
    ]
      .filter(Boolean)
      .join(" · ");
    item.tooltip = b.detail || item.description;
    item.contextValue = "zinnBuild";
    item.iconPath = new vscode.ThemeIcon(
      b.status === "succeeded" ? "pass" : b.status === "failed" ? "error" : "sync",
    );
    item.command = {
      command: "zinn.buildLog",
      title: vscode.l10n.t("Build log"),
      arguments: [node],
    };
    return item;
  }

  async getChildren(node?: PanelNode): Promise<PanelNode[]> {
    if (node) return [];
    const message = (text: string): PanelNode[] => [{ kind: "message", text }];
    try {
      const client = await this.deps.client();
      if (!client) return [];
      const app = await this.target();
      if (this.view) this.view.description = app?.name ?? "";
      if (!app) return message(vscode.l10n.t("Select an app in the Apps view."));
      if (this.which === "env") {
        const rows: PanelNode[] = [
          ...Object.entries(app.env ?? {}).map(([name, value]): PanelNode => ({
            kind: "env",
            app,
            name,
            value: String(value),
          })),
          ...(app.secret_names ?? []).map((name): PanelNode => ({ kind: "env", app, name })),
        ];
        return rows.length ? rows : message(vscode.l10n.t("No variables set yet."));
      }
      if (this.which === "domains")
        return [
          { kind: "domain", app, domain: app.host, builtIn: true },
          ...(app.custom_domains ?? []).map((domain): PanelNode => ({
            kind: "domain",
            app,
            domain,
            builtIn: false,
          })),
        ];
      const builds = await client.builds(app.id);
      this.pollWhile(builds.some((b) => buildInProgress(b.status)));
      return builds.length
        ? builds.map((build): PanelNode => ({ kind: "build", app, build }))
        : message(vscode.l10n.t("No builds yet. This app runs an image you deployed."));
    } catch (err) {
      return message(this.deps.describeFailure(err));
    }
  }

  /** An unfinished build is read again in a while, but only while someone can see the list. */
  private pollWhile(busy: boolean): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (busy && this.view?.visible) this.timer = setTimeout(() => this.refresh(), REFRESH_MS);
  }
}

export function buildStatus(status: string): string {
  switch (status) {
    case "queued":
      return vscode.l10n.t("queued");
    case "building":
      return vscode.l10n.t("building");
    case "succeeded":
      return vscode.l10n.t("succeeded");
    case "failed":
      return vscode.l10n.t("failed");
    default:
      return status;
  }
}

export function registerPanels(deps: PanelDeps) {
  const { ctx, run } = deps;

  const target = async (): Promise<ContainerApp | undefined> => {
    const client = await deps.client();
    if (!client) return undefined;
    const list = await client.listApps();
    const wanted = [ctx.workspaceState.get<string>(PANEL_APP), deps.linkedApp()];
    for (const id of wanted) {
      const hit = id && list.find((a) => a.id === id);
      // The list is enough to find the app; its own page carries the settings to show and edit.
      if (hit) return client.getApp(hit.id);
    }
    return list.length === 1 ? client.getApp(list[0].id) : undefined;
  };

  const env = new PanelProvider("env", target, deps);
  const domains = new PanelProvider("domains", target, deps);
  const builds = new PanelProvider("builds", target, deps);
  const refresh = () => {
    env.refresh();
    domains.refresh();
    builds.refresh();
  };
  env.view = vscode.window.createTreeView("zinn.env", { treeDataProvider: env });
  domains.view = vscode.window.createTreeView("zinn.domains", { treeDataProvider: domains });
  builds.view = vscode.window.createTreeView("zinn.builds", { treeDataProvider: builds });

  const select = async (app: ContainerApp) => {
    if (ctx.workspaceState.get<string>(PANEL_APP) === app.id) return;
    await ctx.workspaceState.update(PANEL_APP, app.id);
    refresh();
  };

  const log = vscode.window.createOutputChannel("Zinn Deploy build");
  /** The build whose log is on screen: opening another one stops following this one. */
  let following: string | undefined;

  /** The signed-in client and the app a command acts on, read fresh (a PATCH replaces the lot). */
  const subject = async (node?: PanelNode) => {
    const client = await deps.client();
    if (!client) {
      void vscode.window.showWarningMessage(vscode.l10n.t("Sign in to Zinn first."));
      return undefined;
    }
    if (node && node.kind !== "message") return { client, app: await client.getApp(node.app.id) };
    const app = (await target()) ?? (await deps.chooseApp());
    if (!app) return undefined;
    await select(app);
    return { client, app: await client.getApp(app.id) };
  };

  const saved = (app: ContainerApp, what: string) => {
    refresh();
    deps.changed();
    void vscode.window.showInformationMessage(
      app.current_release
        ? vscode.l10n.t("{0} {1} is starting a new release to use it.", what, app.name)
        : what,
    );
  };

  const confirm = async (question: string, button: string) =>
    (await vscode.window.showWarningMessage(question, { modal: true }, button)) === button;

  const storeValue = async (
    client: ZinnClient,
    app: ContainerApp,
    name: string,
    value: string,
    secret: boolean,
  ) => {
    if (secret) await client.setSecrets(app.id, { set: { [name]: value } }, deps.idempotencyKey());
    else await client.updateApp(app.id, { env: { ...(app.env ?? {}), [name]: value } });
    saved(app, vscode.l10n.t("{0} saved.", name));
    return true;
  };

  const askValue = (name: string, secret: boolean, current = "") =>
    vscode.window.showInputBox({
      title: name,
      prompt: secret
        ? vscode.l10n.t("The secret's value. It is stored write-only and never shown again.")
        : vscode.l10n.t("The variable's value."),
      value: current,
      password: secret,
      ignoreFocusOut: true,
    });

  ctx.subscriptions.push(
    env,
    domains,
    builds,
    env.view,
    domains.view,
    builds.view,
    log,
    { dispose: () => (following = undefined) },
    builds.view.onDidChangeVisibility((e) => {
      if (e.visible) builds.refresh();
    }),
    run("zinn.panels.chooseApp", async () => {
      const app = await deps.chooseApp();
      if (app) await select(app);
      return app?.id;
    }),

    // ── Environment ─────────────────────────────────────────────────────────────────────────
    run("zinn.env.add", async () => {
      const s = await subject();
      if (!s) return undefined;
      const taken = [...Object.keys(s.app.env ?? {}), ...(s.app.secret_names ?? [])];
      const name = await vscode.window.showInputBox({
        title: vscode.l10n.t("Add a variable to {0}", s.app.name),
        prompt: vscode.l10n.t("The variable's name, for example DATABASE_URL"),
        ignoreFocusOut: true,
        validateInput: (v) => {
          const problem = envNameProblem(v.trim(), taken);
          if (problem === "shape")
            return vscode.l10n.t(
              "Use letters, digits and underscores, and do not start with a digit.",
            );
          if (problem === "reserved") return vscode.l10n.t("PORT is set by Zinn® Deploy.");
          if (problem === "taken")
            return vscode.l10n.t("{0} already exists. Edit it in the list instead.", v.trim());
          return undefined;
        },
      });
      if (!name) return undefined;
      const plain = { label: vscode.l10n.t("Variable (its value stays readable)"), secret: false };
      const hidden = {
        label: vscode.l10n.t("Secret (its value is never shown again)"),
        secret: true,
      };
      const type = await vscode.window.showQuickPick([plain, hidden], { placeHolder: name.trim() });
      if (!type) return undefined;
      const value = await askValue(name.trim(), type.secret);
      if (value === undefined) return undefined;
      return storeValue(s.client, s.app, name.trim(), value, type.secret);
    }),
    run("zinn.env.edit", async (node?: PanelNode) => {
      if (node?.kind !== "env") return undefined;
      const s = await subject(node);
      if (!s) return undefined;
      const secret = (s.app.secret_names ?? []).includes(node.name);
      const value = await askValue(node.name, secret, secret ? "" : (s.app.env?.[node.name] ?? ""));
      if (value === undefined) return undefined;
      return storeValue(s.client, s.app, node.name, value, secret);
    }),
    run("zinn.env.remove", async (node?: PanelNode) => {
      if (node?.kind !== "env") return undefined;
      const button = vscode.l10n.t("Remove");
      const question = vscode.l10n.t("Remove {0} from {1}?", node.name, node.app.name);
      if (!(await confirm(question, button))) return undefined;
      const s = await subject(node);
      if (!s) return undefined;
      if ((s.app.secret_names ?? []).includes(node.name))
        await s.client.setSecrets(s.app.id, { remove: [node.name] }, deps.idempotencyKey());
      else {
        const next = { ...(s.app.env ?? {}) };
        delete next[node.name];
        await s.client.updateApp(s.app.id, { env: next });
      }
      saved(s.app, vscode.l10n.t("{0} removed.", node.name));
      return true;
    }),

    // ── Domains ─────────────────────────────────────────────────────────────────────────────
    run("zinn.domains.add", async () => {
      const s = await subject();
      if (!s) return undefined;
      const typed = await vscode.window.showInputBox({
        title: vscode.l10n.t("Add a domain to {0}", s.app.name),
        prompt: vscode.l10n.t("The domain name, for example app.example.com"),
        ignoreFocusOut: true,
        validateInput: (v) =>
          isDomainName(v) ? undefined : vscode.l10n.t("Enter a domain name, without https://."),
      });
      if (!typed) return undefined;
      const domain = typed.trim().toLowerCase();
      await s.client.updateApp(s.app.id, {
        custom_domains: addDomain(s.app.custom_domains ?? [], domain),
      });
      refresh();
      deps.changed();
      const copy = vscode.l10n.t("Copy address");
      void vscode.window
        .showInformationMessage(
          vscode.l10n.t("{0} added. Now point a CNAME record for {0} at {1}.", domain, s.app.host),
          copy,
        )
        .then((choice) => {
          if (choice === copy) void vscode.env.clipboard.writeText(s.app.host);
        });
      return true;
    }),
    run("zinn.domains.remove", async (node?: PanelNode) => {
      if (node?.kind !== "domain" || node.builtIn) return undefined;
      const button = vscode.l10n.t("Remove");
      const question = vscode.l10n.t("Remove {0} from {1}?", node.domain, node.app.name);
      if (!(await confirm(question, button))) return undefined;
      const s = await subject(node);
      if (!s) return undefined;
      await s.client.updateApp(s.app.id, {
        custom_domains: (s.app.custom_domains ?? []).filter((d) => d !== node.domain),
      });
      saved(s.app, vscode.l10n.t("{0} removed.", node.domain));
      return true;
    }),
    run("zinn.domains.open", async (node?: PanelNode) => {
      if (node?.kind !== "domain") return undefined;
      return vscode.env.openExternal(vscode.Uri.parse(`https://${node.domain}`));
    }),
    run("zinn.domains.copyTarget", async (node?: PanelNode) => {
      if (node?.kind !== "domain") return undefined;
      await vscode.env.clipboard.writeText(node.app.host);
      void vscode.window.showInformationMessage(vscode.l10n.t("Copied {0}.", node.app.host));
      return node.app.host;
    }),

    // ── Builds ──────────────────────────────────────────────────────────────────────────────
    run("zinn.buildLog", async (node?: PanelNode) => {
      const s = await subject(node?.kind === "build" ? node : undefined);
      if (!s) return undefined;
      const id = node?.kind === "build" ? node.build.id : (await s.client.builds(s.app.id))[0]?.id;
      if (!id) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("No builds yet. This app runs an image you deployed."),
        );
        return undefined;
      }
      following = id;
      let shown = "";
      const show = (b: ContainerBuild) => {
        const text = formatBuildLog(
          b,
          s.app.name,
          buildStatus(b.status),
          buildInProgress(b.status)
            ? vscode.l10n.t("Waiting for the build to print something…")
            : vscode.l10n.t("This build left no log."),
        );
        if (text !== shown) log.replace(text);
        shown = text;
      };
      const first = await s.client.build(s.app.id, id);
      if (following !== id) return undefined;
      show(first);
      log.show(true);
      const follow = async () => {
        let misses = 0;
        for (;;) {
          await new Promise((r) => setTimeout(r, FOLLOW_MS));
          if (following !== id) return;
          try {
            const now = await s.client.build(s.app.id, id);
            if (following !== id) return;
            misses = 0;
            show(now);
            if (!buildInProgress(now.status)) {
              builds.refresh();
              deps.changed();
              return;
            }
          } catch (err) {
            if (++misses < MAX_MISSES) continue;
            if (following === id) log.appendLine(`\n${deps.describeFailure(err)}`);
            return;
          }
        }
      };
      if (buildInProgress(first.status)) void follow();
      return shown;
    }),
  );

  return { env, domains, builds, refresh, select };
}

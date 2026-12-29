/* A recording stand-in for the `vscode` module, enough for the extension to activate in a unit
 * test. Everything it registers lands in `registry`, and dialogs answer from `answers`. */
type Listener<T> = (e: T) => void;

export class EventEmitter<T = void> {
  private listeners: Listener<T>[] = [];
  event = (l: Listener<T>) => {
    this.listeners.push(l);
    return { dispose: () => undefined };
  };
  fire(e: T) {
    for (const l of this.listeners) l(e);
  }
  dispose() {}
}

export interface StubTreeView {
  description?: string;
  visible: boolean;
  selection: EventEmitter<{ selection: unknown[] }>;
}

export const registry = {
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  trees: new Map<string, unknown>(),
  mcpProviders: new Map<
    string,
    {
      provideMcpServerDefinitions: () => Promise<unknown[]>;
      onDidChangeMcpServerDefinitions: (l: () => void) => unknown;
    }
  >(),
  context: new Map<string, unknown>(),
  messages: [] as string[],
  views: new Map<string, StubTreeView>(),
  channels: new Map<string, { text: string }>(),
  clipboard: "",
  opened: [] as string[],
  status: undefined as
    { text: string; tooltip: unknown; command: string; visible: boolean } | undefined,
};

export class MarkdownString {
  isTrusted: unknown = false;
  constructor(
    public value = "",
    readonly supportThemeIcons = false,
  ) {}
  appendMarkdown(v: string) {
    this.value += v;
    return this;
  }
}

export const answers = {
  input: [] as (string | undefined)[],
  quickPick: [] as unknown[],
  warning: [] as (string | undefined)[],
};

export class ThemeIcon {
  constructor(readonly id: string) {}
}
export class TreeItem {
  id?: string;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  constructor(readonly label: string) {}
}
export class Uri {
  private constructor(readonly value: string) {}
  static parse(v: string) {
    return new Uri(v);
  }
  toString() {
    return this.value;
  }
}
export class McpHttpServerDefinition {
  constructor(
    readonly label: string,
    readonly uri: Uri,
    readonly headers: Record<string, string>,
    readonly version?: string,
  ) {}
}
export enum StatusBarAlignment {
  Left = 1,
}
export enum ProgressLocation {
  Notification = 15,
}

export const l10n = {
  t: (msg: string, ...args: unknown[]) =>
    msg.replace(/\{(\d+)\}/g, (_, i: string) => String(args[Number(i)])),
};

const settings = new Map<string, unknown>();
export const workspace = {
  getConfiguration: () => ({ get: <T>(k: string) => settings.get(k) as T }),
  onDidChangeConfiguration: () => ({ dispose() {} }),
  settings,
};

export const commands = {
  registerCommand: (name: string, fn: (...args: unknown[]) => unknown) => {
    registry.commands.set(name, fn);
    return { dispose() {} };
  },
  executeCommand: async (name: string, ...args: unknown[]) => {
    if (name === "setContext") {
      registry.context.set(String(args[0]), args[1]);
      return undefined;
    }
    return registry.commands.get(name)?.(...args);
  },
};

const note = (m: string) => {
  registry.messages.push(m);
  return Promise.resolve(undefined);
};
export const window = {
  createOutputChannel: (name: string) => {
    const channel = {
      text: "",
      appendLine(v: string) {
        channel.text += `${v}\n`;
      },
      replace(v: string) {
        channel.text = v;
      },
      clear() {
        channel.text = "";
      },
      show() {},
      dispose() {},
    };
    registry.channels.set(name, channel);
    return channel;
  },
  createTreeView: (id: string, opts: { treeDataProvider: unknown }) => {
    registry.trees.set(id, opts.treeDataProvider);
    const selection = new EventEmitter<{ selection: unknown[] }>();
    const view = {
      visible: false,
      selection,
      onDidChangeSelection: selection.event,
      onDidChangeVisibility: new EventEmitter<{ visible: boolean }>().event,
      dispose() {},
    };
    registry.views.set(id, view);
    return view;
  },
  createStatusBarItem: () => {
    const item = {
      text: "",
      tooltip: "" as unknown,
      command: "",
      visible: false,
      show() {
        item.visible = true;
      },
      hide() {
        item.visible = false;
      },
      dispose() {},
    };
    registry.status = item;
    return item;
  },
  registerTreeDataProvider: (id: string, p: unknown) => {
    registry.trees.set(id, p);
    return { dispose() {} };
  },
  showInputBox: async (opts: { validateInput?: (v: string) => string | undefined }) => {
    const v = answers.input.shift();
    if (v !== undefined && opts.validateInput?.(v)) return undefined;
    return v;
  },
  showQuickPick: async () => answers.quickPick.shift(),
  showWarningMessage: async (m: string) => {
    registry.messages.push(m);
    return answers.warning.shift();
  },
  showInformationMessage: note,
  showErrorMessage: note,
  withProgress: async (_o: unknown, fn: () => Promise<unknown>) => fn(),
};

export const env = {
  language: "en",
  clipboard: {
    writeText: async (v: string) => {
      registry.clipboard = v;
    },
  },
  openExternal: async (u: Uri) => {
    registry.opened.push(u.toString());
    return true;
  },
};

export const lm = {
  registerMcpServerDefinitionProvider: (id: string, p: never) => {
    registry.mcpProviders.set(id, p);
    return { dispose() {} };
  },
};

/** Cursor's extra namespace; empty here means "not Cursor". */
export const cursor: {
  mcp?: { registerServer: (s: unknown) => unknown; unregisterServer: (n: string) => unknown };
} = {};

export function makeContext() {
  const secrets = new Map<string, string>();
  const secretEvents = new EventEmitter<{ key: string }>();
  const state = new Map<string, unknown>();
  return {
    subscriptions: [] as unknown[],
    secrets: {
      get: async (k: string) => secrets.get(k),
      store: async (k: string, v: string) => {
        secrets.set(k, v);
        secretEvents.fire({ key: k });
      },
      delete: async (k: string) => {
        secrets.delete(k);
        secretEvents.fire({ key: k });
      },
      onDidChange: secretEvents.event,
    },
    workspaceState: {
      get: (k: string) => state.get(k),
      update: async (k: string, v: unknown) => void state.set(k, v),
    },
    extension: { packageJSON: { version: "1.0.0" } },
    _secrets: secrets,
  };
}

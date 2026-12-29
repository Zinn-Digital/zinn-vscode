/**
 * Cursor's own way to give its AI an MCP server.
 *
 * Cursor ships VS Code's `lm.registerMcpServerDefinitionProvider` as a function that only logs
 * "not supported" (read in Cursor 3.36.4, 2026-12-28), so the VS Code registration is silent
 * there. `vscode.cursor.mcp` is the call Cursor answers; it takes one plain server entry and
 * has no change event, so a changed token or address means unregister, then register again.
 */
import * as vscode from "vscode";

/** The name Cursor lists the server under. */
export const CURSOR_SERVER = "zinn";

interface CursorMcp {
  registerServer(server: {
    name: string;
    server: { url: string; headers?: Record<string, string> };
  }): unknown;
  unregisterServer(name: string): unknown;
}

function cursorMcp(): CursorMcp | undefined {
  const mcp = (vscode as unknown as { cursor?: { mcp?: Partial<CursorMcp> } }).cursor?.mcp;
  return typeof mcp?.registerServer === "function" && typeof mcp.unregisterServer === "function"
    ? (mcp as CursorMcp)
    : undefined;
}

export interface McpEntry {
  readonly url: string;
  /** Absent: Cursor signs in through the browser. */
  readonly token?: string;
}

/**
 * Registers the server with Cursor and keeps it current. Returns undefined in any other editor.
 * Runs are chained: two quick changes must not end with the older entry registered last.
 */
export function registerWithCursor(
  entry: () => Promise<McpEntry>,
  changed: vscode.Event<void>,
  log: (message: string) => void,
): vscode.Disposable | undefined {
  const mcp = cursorMcp();
  if (!mcp) return undefined;
  let current: string | undefined;
  let queue: Promise<void> = Promise.resolve();

  const apply = async (): Promise<void> => {
    const { url, token } = await entry();
    const next = JSON.stringify([url, token ?? null]);
    if (next === current) return;
    if (current !== undefined) await mcp.unregisterServer(CURSOR_SERVER);
    current = undefined;
    await mcp.registerServer({
      name: CURSOR_SERVER,
      server: token ? { url, headers: { Authorization: `Bearer ${token}` } } : { url },
    });
    current = next;
  };
  const run = (): void => {
    queue = queue.then(apply).catch((err: unknown) => {
      log(`Cursor MCP registration failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  run();
  const sub = changed(run);
  return {
    dispose() {
      sub.dispose();
      queue = queue
        .then(async () => {
          if (current !== undefined) await mcp.unregisterServer(CURSOR_SERVER);
          current = undefined;
        })
        .catch(() => undefined);
    },
  };
}

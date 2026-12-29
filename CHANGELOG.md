# Changelog

## 1.1.2 (2026-12-28)

- Cursor: the Zinn® MCP server is now registered with Cursor's AI too. Before, the extension worked in Cursor but its AI did not get the Zinn tools.

## 1.1.1 (2026-12-26)

- The status of an app, release, build or site is shown in the editor's language in every view, menu and message.
- When the platform turns a request down, the reason is shown in the editor's language too.

## 1.1.0 (2026-12-25)

- New **Environment** panel: see an app's variables, add, change and remove them, and store secrets that are never shown again.
- New **Domains** panel: add and remove an app's own domains, and copy the address to point a CNAME at.
- New **Builds** panel: every build with its status and source; click one to read its log, which follows a running build to the end.
- The panels show the app selected in the Apps view. They do the same jobs as `zinnector apps env`, `domains` and `builds`.

## 1.0.3 (2026-12-25)

- The listing now says what every Zinn Deploy app gets: deploy before you sign up, keys in code stopped before the build, package checks after every build, and fix-it steps your editor's AI can apply.

## 1.0.2 (2026-12-24)

- Status bar for the linked app now shows the last deploy, the plan cost this month and a one-click roll back to the previous release (new commands: Roll back to the previous release, App status actions). Refreshes every minute.

## 1.0.1 (2026-12-23)

- The extension is now listed as **Zinn Deploy** (same publisher, `zinn-digital`).
- Published to both the Visual Studio Marketplace and Open VSX automatically on every version bump.

## 1.0.0 (2026-12-20)

- First release.
- Zinn MCP server for the editor's AI, with browser sign-in (or a `zmcp_` token).
- Apps and Sites views.
- Deploy (tags pinned to their `@sha256` digest), roll back, logs, open live URL, open in the dashboard.
- API key kept in the editor's secret storage.
- English and Arabic interface.

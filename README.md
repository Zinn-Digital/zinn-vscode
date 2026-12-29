# Zinn Digital for VS Code

Deploy, roll back and watch your **Zinn® Deploy** apps and your Zinn Digital sites without leaving the editor, and give your editor's AI the **Zinn® MCP server**.

Works in VS Code, Cursor, Windsurf, VSCodium and every editor that installs from the Visual Studio Marketplace or Open VSX.

## Features

- **Zinn® MCP server, built in.** Your editor's AI gets the Zinn Digital tools: sites, DNS, backups, deploys, logs and more. It works in VS Code (Copilot agent mode) and in Cursor, where it is listed as `extension-zinn` in the MCP settings. You sign in through the browser; nothing to paste. For any other editor, add the server by hand: https://zinndigital.com/developers/mcp
- **Apps view.** Every Zinn Deploy app with its live revision and status.
- **Deploy.** Deploy a container image to an app. A tag is pinned to its `@sha256` digest before it is sent, so what you deploy is exactly what runs.
- **Roll back** to any earlier revision in one step.
- **Environment panel.** An app's variables, with add, change and remove. Secrets are stored write-only: the panel shows their names, never their values.
- **Domains panel.** Add or remove an app's own domains and copy the address to point your CNAME at (own domains need a paid plan).
- **Builds panel.** Every build with its status and source. Click one to read its log; a running build is followed to the end.
- **Logs.** Stream an app's recent logs into an output panel.
- **Open live URL** and **Open in the dashboard** from the tree or the command palette.
- **Sites view.** Your hosting sites at a glance.
- **Status bar** for the app this workspace is linked to: live state, the last deploy (release and how long ago), what its plan costs this month, and a one-click roll back to the previous release (one confirmation). Click it for open, logs, deploy and roll back.
- English and Arabic interface.

## What every Zinn Deploy app gets

- **Deploy before you sign up.** Run `npx @zinn-digital/zinn deploy` in a public Git repository and get a live address with no account. It stays up for 24 hours; claim it with a free account to keep it.
- **Keys pasted into code are stopped.** Before every build Zinn Deploy looks for API keys and private keys, and if it finds one the build stops before anything is deployed. The build log names the file and line, never the key.
- **Fake, lookalike and vulnerable packages caught.** Every package your app depends on is checked after each build.
- **Fix it automatically.** When a build fails or your app stops, the app's page reads the logs and tells you the cause and the steps to fix it, also as JSON that your editor's AI can apply through the Zinn® MCP server.
- **Deploy on every push** to GitHub, a preview app for every pull request, and one-click rollback.

## Getting started

1. Install the extension.
2. In the Zinn Digital view, choose **Sign in with an API key** and paste a key from your dashboard (**Settings → API keys**). The key is kept in the editor's secret storage, never in settings.
3. Pick an app, then **Deploy**, **Roll back** or **Show logs**.

To use only the MCP server you do not need a key at all: ask your editor's AI to use the Zinn Digital tools and it signs you in through the browser.

## Settings

| Setting               | What it does                                                                |
| --------------------- | --------------------------------------------------------------------------- |
| `zinn.apiUrl`         | The Zinn Digital API address. Change it only if support asks you to.        |
| `zinn.dashboardUrl`   | The dashboard address, used for links.                                      |
| `zinn.organizationId` | Optional. For a reseller or agency key: the client organisation to act for. |

## Links

- Zinn Deploy: https://zinndigital.com/container-hosting
- Developers: https://zinndigital.com/developers
- MCP server: https://zinndigital.com/developers/mcp
- Support: https://zinndigital.com/contact
- Source: https://github.com/Zinn-Digital/zinn-vscode

## Credits

Made by Neil Lock — CEO, Zinn Digital® Ltd. https://zinndigital.com

Zinn Digital® is a registered trade mark of Zinn Digital Ltd (EUIPO 018672629).

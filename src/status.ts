import * as vscode from "vscode";

/**
 * The word a person reads for a status the API sends: apps, releases, builds and sites. Icons and
 * logic keep comparing the raw value. A status this version does not know is shown as sent, so a
 * new one on the platform is never hidden. Each case is a literal `l10n.t` call because
 * `scripts/l10n-keys.mjs` checks the bundles against literals.
 */
export function statusWord(status: string): string {
  switch (status) {
    case "created":
      return vscode.l10n.t("created");
    case "deploying":
      return vscode.l10n.t("deploying");
    case "running":
      return vscode.l10n.t("running");
    case "failed":
      return vscode.l10n.t("failed");
    case "suspended":
      return vscode.l10n.t("suspended");
    case "sleeping":
      return vscode.l10n.t("sleeping");
    case "deleting":
      return vscode.l10n.t("deleting");
    case "deleted":
      return vscode.l10n.t("deleted");
    case "pending":
      return vscode.l10n.t("pending");
    case "live":
      return vscode.l10n.t("live");
    case "superseded":
      return vscode.l10n.t("superseded");
    case "queued":
      return vscode.l10n.t("queued");
    case "building":
      return vscode.l10n.t("building");
    case "succeeded":
      return vscode.l10n.t("succeeded");
    case "provisioning":
      return vscode.l10n.t("provisioning");
    case "active":
      return vscode.l10n.t("active");
    case "restricted":
      return vscode.l10n.t("restricted");
    case "quarantined":
      return vscode.l10n.t("quarantined");
    default:
      return status;
  }
}

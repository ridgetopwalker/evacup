import { t } from "../i18n/en";

function asAlertLabel(name: string): string {
  const n = name.trim();
  if (!n) return t("officialAlertGeneric");
  return /[:.]$/.test(n) ? n : `${n} alert:`;
}

/**
 * Official-alert source label from CAP `sender` or `senderName`.
 * Known public agencies are named; opaque emails fall back to a generic label.
 */
export function officialSourceLabel(alert: { sender?: string; senderName?: string }): string {
  const senderName = alert.senderName?.trim() ?? "";
  if (senderName) return asAlertLabel(senderName);
  const sender = alert.sender?.trim() ?? "";
  if (!sender) return t("officialAlertGeneric");
  const lower = sender.toLowerCase();
  if (lower.includes("ntwc") || lower.includes("tsunami.gov")) return t("officialNtwcAlert");
  if (lower.includes("weather.gov") || /(^|[^a-z])nws([^a-z]|$)/.test(lower)) return t("officialNwsAlert");
  if (sender.includes("@")) return t("officialAlertGeneric");
  return asAlertLabel(sender);
}

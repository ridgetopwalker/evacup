import { t, type StringKey } from "../i18n/en";
import { formatPackSize } from "../adapter/packSize";
import { AreaDownloadError, type AreaDownloadErrorCode } from "../offline/areaDownloads";

/**
 * Complete mapping from A3 `AreaDownloadErrorCode` to the Lawyer-cleared UI string key.
 * `aborted` maps to `null` (user cancel or abort-on-remove: no error text, nothing listed).
 */
export const DOWNLOAD_ERROR_KEY_MAP: Readonly<Record<AreaDownloadErrorCode, StringKey | null>> = {
  offline: "area.downloads.offline",
  network: "area.downloads.connectionLost",
  quota: "area.downloads.notEnoughSpace",
  storage: "area.downloads.failed",
  unsigned: "area.downloads.signatureFailed",
  signature: "area.downloads.signatureFailed",
  verification: "area.downloads.signatureFailed",
  rollback: "area.downloads.signatureFailed",
  aborted: null,
  "invalid-area": "area.downloads.failed",
};

export interface DownloadErrorContext {
  areaName: string;
  bytes?: number;
}

/** Resolve the typed A3 error code from an unknown rejection value. */
export function extractDownloadErrorCode(err: unknown): AreaDownloadErrorCode | "unknown" {
  if (err instanceof AreaDownloadError) return err.code;
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && Object.prototype.hasOwnProperty.call(DOWNLOAD_ERROR_KEY_MAP, code)) {
      return code as AreaDownloadErrorCode;
    }
  }
  return "unknown";
}

/**
 * Format the Lawyer-approved user-facing error message for a download error code.
 * Returns `null` for `aborted` (cancelled downloads show no error text).
 * Never surfaces raw `error.message` text.
 */
export function downloadErrorText(
  code: AreaDownloadErrorCode | "unknown",
  ctx: DownloadErrorContext,
): string | null {
  if (code === "aborted") return null;
  const key: StringKey = code === "unknown" ? "area.downloads.failed" : (DOWNLOAD_ERROR_KEY_MAP[code] ?? "area.downloads.failed");
  if (key === "area.downloads.offline") {
    return t(key, { areaName: ctx.areaName });
  }
  if (key === "area.downloads.notEnoughSpace") {
    if (ctx.bytes == null || !Number.isFinite(ctx.bytes) || ctx.bytes <= 0) {
      return t("area.downloads.failed");
    }
    const size = formatPackSize(ctx.bytes);
    if (!size) return t("area.downloads.failed");
    return t(key, { areaName: ctx.areaName, size });
  }
  return t(key);
}

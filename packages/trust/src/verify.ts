import { validHybridKeyIds } from "@evacup/core";
import type { TrustedHybridKey } from "@evacup/core";
import type { RoleThreshold, TrustSignature, TrustVerifyOptions } from "./types.js";

export class TrustError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "TrustError";
  }
}

export function isExpired(expires: string, now: string): boolean {
  return Date.parse(expires) < Date.parse(now);
}

export async function assertThreshold(
  payload: Uint8Array,
  signatures: readonly TrustSignature[],
  keys: readonly TrustedHybridKey[],
  role: RoleThreshold,
  options: TrustVerifyOptions = {},
): Promise<void> {
  const allowed = keys.filter((key) => role.keyIds.includes(key.keyId));
  const valid = await validHybridKeyIds(payload, signatures, allowed, { mlDsaVerify: options.mlDsaVerify });
  const distinct = new Set(valid.filter((keyId) => role.keyIds.includes(keyId)));
  if (distinct.size < role.threshold) {
    throw new TrustError("threshold", "Signature threshold was not met");
  }
}

export function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""));
}

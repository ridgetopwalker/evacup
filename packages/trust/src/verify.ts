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

export const SIGNATURE_POLICIES = ["ed25519", "hybrid"] as const;
export type SignaturePolicy = (typeof SIGNATURE_POLICIES)[number];

/** True when the root policy requires every signing key to carry ML-DSA-65 as well as Ed25519. */
export function hybridRequired(
  policy: { minClientSignaturePolicy: string; hybridRequiredAfter: string | null }, now: string,
): boolean {
  if (policy.minClientSignaturePolicy === "hybrid") return true;
  if (policy.minClientSignaturePolicy !== "ed25519") {
    throw new TrustError("policy", "Unknown minClientSignaturePolicy");
  }
  return policy.hybridRequiredAfter !== null && Date.parse(now) >= Date.parse(policy.hybridRequiredAfter);
}

export function assertKeyMeetsPolicy(
  keys: readonly { alg: string }[], policy: { minClientSignaturePolicy: string; hybridRequiredAfter: string | null },
  now: string,
): void {
  if (!hybridRequired(policy, now)) return;
  const algs = new Set(keys.map((key) => key.alg));
  if (!algs.has("Ed25519") || !algs.has("ML-DSA-65")) {
    throw new TrustError("policy-hybrid", "Root policy requires a hybrid Ed25519 + ML-DSA-65 key");
  }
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

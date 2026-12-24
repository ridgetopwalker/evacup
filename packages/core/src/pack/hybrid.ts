/**
 * Hybrid signature verification for schemaVersion 3 packs and every new signed
 * trust object. A key counts as valid only when every algorithm listed for that
 * key verifies. Dropping the ML-DSA signature of a hybrid key is a downgrade
 * and fails closed.
 */
import type { PackManifest, PackMultiSignature } from "../types.js";
import { isNonemptyString, isRecord } from "../validation.js";
import {
  decodeBase64Exact, defaultMlDsa65Verifier, ML_DSA_65_PUBLIC_KEY_BYTES, ML_DSA_65_SIGNATURE_BYTES,
  type MlDsa65Verifier,
} from "./mldsa.js";

export type SignatureAlgorithm = "Ed25519" | "ML-DSA-65";

export interface TrustedAlgorithmKey {
  readonly alg: SignatureAlgorithm;
  /** Ed25519: base64 SPKI. ML-DSA-65: base64 raw 1952-byte public key. */
  readonly publicKey: string;
}

export interface TrustedHybridKey {
  readonly keyId: string;
  readonly keys: readonly TrustedAlgorithmKey[];
}

export interface HybridVerifyOptions {
  readonly mlDsaVerify?: MlDsa65Verifier;
}

const ED25519_SIG = /^[A-Za-z\d+/]{86}==$/;

export function isSignatureAlgorithm(value: unknown): value is SignatureAlgorithm {
  return value === "Ed25519" || value === "ML-DSA-65";
}

export function isMultiSignature(value: unknown): value is PackMultiSignature {
  return isRecord(value) && isSignatureAlgorithm(value.alg) && isNonemptyString(value.keyId)
    && typeof value.value === "string";
}

async function importEd25519(spkiBase64: string): Promise<CryptoKey | null> {
  try {
    const spki = Uint8Array.from(atob(spkiBase64), (character) => character.charCodeAt(0));
    return await crypto.subtle.importKey("spki", spki, "Ed25519", false, ["verify"]);
  } catch {
    return null;
  }
}

async function verifyEd25519(spkiBase64: string, payload: Uint8Array, value: string): Promise<boolean> {
  if (!ED25519_SIG.test(value)) return false;
  const key = await importEd25519(spkiBase64);
  if (!key) return false;
  try {
    const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
    if (bytes.byteLength !== 64) return false;
    return await crypto.subtle.verify("Ed25519", key, bytes, Uint8Array.from(payload));
  } catch {
    return false;
  }
}

async function verifyMlDsa(
  publicKeyBase64: string, payload: Uint8Array, value: string, verifier: MlDsa65Verifier,
): Promise<boolean> {
  const publicKey = decodeBase64Exact(publicKeyBase64, ML_DSA_65_PUBLIC_KEY_BYTES);
  const signature = decodeBase64Exact(value, ML_DSA_65_SIGNATURE_BYTES);
  if (!publicKey || !signature) return false;
  try {
    return (await verifier(publicKey, payload, signature)) === true;
  } catch {
    return false;
  }
}

/**
 * Returns true when at least one trusted keyId has every listed algorithm
 * verified. Threshold counting of distinct keyIds is done by the caller.
 */
export async function verifyHybridSignatures(
  payload: Uint8Array,
  signatures: readonly PackMultiSignature[],
  trustedKeys: readonly TrustedHybridKey[],
  options: HybridVerifyOptions = {},
): Promise<boolean> {
  return (await validHybridKeyIds(payload, signatures, trustedKeys, options)).length > 0;
}

/** Distinct keyIds whose every listed algorithm verified. */
export async function validHybridKeyIds(
  payload: Uint8Array,
  signatures: readonly PackMultiSignature[],
  trustedKeys: readonly TrustedHybridKey[],
  options: HybridVerifyOptions = {},
): Promise<string[]> {
  const mlDsaVerify = options.mlDsaVerify ?? defaultMlDsa65Verifier;
  const byId = new Map(trustedKeys.map((key) => [key.keyId, key]));
  const grouped = new Map<string, PackMultiSignature[]>();
  for (const signature of signatures) {
    const list = grouped.get(signature.keyId) ?? [];
    list.push(signature);
    grouped.set(signature.keyId, list);
  }
  const valid: string[] = [];
  for (const [keyId, group] of grouped) {
    const trusted = byId.get(keyId);
    if (!trusted || trusted.keys.length === 0) continue;
    let allPassed = true;
    for (const algorithm of trusted.keys) {
      const match = group.find((signature) => signature.alg === algorithm.alg);
      // A hybrid key with a missing algorithm signature is a downgrade.
      if (!match || !match.value) {
        allPassed = false;
        break;
      }
      const ok = algorithm.alg === "Ed25519"
        ? await verifyEd25519(algorithm.publicKey, payload, match.value)
        : await verifyMlDsa(algorithm.publicKey, payload, match.value, mlDsaVerify);
      if (!ok) {
        allPassed = false;
        break;
      }
    }
    if (allPassed) valid.push(keyId);
  }
  return valid;
}

/** Builds a v3 verifier from trusted hybrid keys. */
export function createHybridPackVerifier(
  trustedKeys: readonly TrustedHybridKey[], options: HybridVerifyOptions = {},
): (payload: Uint8Array, manifest: PackManifest) => Promise<boolean> {
  const keys = trustedKeys.map((key) => ({ keyId: key.keyId, keys: [...key.keys] }));
  return async (payload, manifest) => {
    if (manifest.schemaVersion !== 3 || !manifest.signatures?.length) return false;
    return verifyHybridSignatures(payload, manifest.signatures, keys, options);
  };
}

/**
 * Compatibility path for callers that still pass an Ed25519-only verifier.
 * Hybrid signatures fail closed here so a missing ML-DSA verifier cannot
 * silently accept a downgraded pack.
 */
export async function verifyV3WithLegacyEd25519(
  payload: Uint8Array,
  signatures: readonly PackMultiSignature[],
  verifySignature: (payload: Uint8Array, signature: { algorithm: "Ed25519"; keyId: string; value: string }) => Promise<boolean>,
): Promise<boolean> {
  if (signatures.some((signature) => signature.alg !== "Ed25519")) return false;
  const seen = new Set<string>();
  for (const signature of signatures) {
    if (seen.has(signature.keyId) || !signature.value) return false;
    seen.add(signature.keyId);
    const ok = await verifySignature(payload, {
      algorithm: "Ed25519", keyId: signature.keyId, value: signature.value,
    });
    if (!ok) return false;
  }
  return signatures.length > 0;
}

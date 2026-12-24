/**
 * ML-DSA-65 (FIPS 204) helpers. WebCrypto has no ML-DSA, so verification uses
 * the vetted @noble/post-quantum implementation unless the caller injects
 * another verifier. A missing verifier fails closed: a hybrid key cannot be
 * accepted on Ed25519 alone.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;

export type MlDsa65Verifier = (
  publicKey: Uint8Array, payload: Uint8Array, signature: Uint8Array,
) => boolean | Promise<boolean>;

/** Decode standard base64 and require an exact byte length. */
export function decodeBase64Exact(value: string, length: number): Uint8Array | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const binary = atob(value);
    if (binary.length !== length) return null;
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Default ML-DSA-65 verifier used when the caller does not inject one. */
export const defaultMlDsa65Verifier: MlDsa65Verifier = (publicKey, payload, signature) => {
  if (publicKey.byteLength !== ML_DSA_65_PUBLIC_KEY_BYTES
    || signature.byteLength !== ML_DSA_65_SIGNATURE_BYTES) {
    return false;
  }
  try {
    return ml_dsa65.verify(signature, payload, publicKey) === true;
  } catch {
    return false;
  }
};

/** Signs with ML-DSA-65. Used by pack-builder and tests; private keys never enter the apps. */
export function signMlDsa65(secretKey: Uint8Array, payload: Uint8Array): Uint8Array {
  // Deterministic signing keeps two builds of the same inputs byte-identical.
  return ml_dsa65.sign(payload, secretKey, { extraEntropy: false });
}

export function generateMlDsa65KeyPair(seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  return seed ? ml_dsa65.keygen(seed) : ml_dsa65.keygen();
}

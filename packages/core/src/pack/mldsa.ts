/**
 * ML-DSA-65 (FIPS 204) helpers. Node 24 can sign and verify ML-DSA-65 in
 * `node:crypto`. Browsers and older Node releases fall back to the vetted
 * `@noble/post-quantum` implementation. A missing verifier fails closed: a
 * hybrid key cannot be accepted on Ed25519 alone.
 *
 * Public keys on the wire stay the raw 1952-byte FIPS encoding so Node and
 * noble signatures remain interchangeable. New keys use 32-byte seeds.
 * Existing expanded 4032-byte keys continue to sign with noble.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const ML_DSA_65_SECRET_KEY_BYTES = 4032;
export const ML_DSA_65_SEED_BYTES = 32;

export type MlDsa65Verifier = (
  publicKey: Uint8Array, payload: Uint8Array, signature: Uint8Array,
) => boolean | Promise<boolean>;

interface NodeMlDsaCrypto {
  generateKeyPairSync(type: string): { publicKey: NodeMlDsaKey; privateKey: NodeMlDsaKey };
  createPublicKey(input: { key: { kty: string; alg: string; pub: string }; format: "jwk" }): NodeMlDsaKey;
  createPrivateKey(input: { key: { kty: string; alg: string; pub: string; priv: string }; format: "jwk" }): NodeMlDsaKey;
  sign(algorithm: null, data: Uint8Array, key: NodeMlDsaKey): Uint8Array;
  verify(algorithm: null, data: Uint8Array, key: NodeMlDsaKey, signature: Uint8Array): boolean;
}

interface NodeMlDsaKey {
  export(options: { format: "jwk" }): { pub?: string; priv?: string };
}

let nativeCrypto: NodeMlDsaCrypto | null | undefined;

function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

/**
 * Loads Node's native ML-DSA-65 only when this runtime actually implements it.
 * The probe stays off `node:crypto` imports so the browser bundle remains valid.
 */
function nodeMlDsaCrypto(): NodeMlDsaCrypto | null {
  if (nativeCrypto !== undefined) return nativeCrypto;
  nativeCrypto = null;
  const proc = (globalThis as {
    process?: { getBuiltinModule?: (id: string) => NodeMlDsaCrypto; versions?: { node?: string } };
  }).process;
  if (!proc?.versions?.node || typeof proc.getBuiltinModule !== "function") return nativeCrypto;
  try {
    const crypto = proc.getBuiltinModule("node:crypto");
    crypto.generateKeyPairSync("ml-dsa-65");
    nativeCrypto = crypto;
  } catch {
    nativeCrypto = null;
  }
  return nativeCrypto;
}

/** True when this runtime can verify ML-DSA-65 with `node:crypto`. */
export function nativeMlDsa65Available(): boolean {
  return nodeMlDsaCrypto() !== null;
}

function nativePublicKey(crypto: NodeMlDsaCrypto, publicKey: Uint8Array): NodeMlDsaKey {
  return crypto.createPublicKey({
    key: { kty: "AKP", alg: "ML-DSA-65", pub: encodeBase64Url(publicKey) },
    format: "jwk",
  });
}

function nobleVerify(publicKey: Uint8Array, payload: Uint8Array, signature: Uint8Array): boolean {
  try {
    return ml_dsa65.verify(signature, payload, publicKey) === true;
  } catch {
    return false;
  }
}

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
  const crypto = nodeMlDsaCrypto();
  if (crypto) {
    try {
      return crypto.verify(null, payload, nativePublicKey(crypto, publicKey), signature) === true;
    } catch {
      return false;
    }
  }
  return nobleVerify(publicKey, payload, signature);
};

function expandedSecret(secretKey: Uint8Array): Uint8Array {
  if (secretKey.byteLength === ML_DSA_65_SECRET_KEY_BYTES) return secretKey;
  if (secretKey.byteLength === ML_DSA_65_SEED_BYTES) return ml_dsa65.keygen(secretKey).secretKey;
  throw new Error("ML-DSA-65 secret key must be a 32-byte seed or a 4032-byte expanded key");
}

/** Signs with ML-DSA-65. Used by pack-builder and tests; private keys never enter the apps. */
export function signMlDsa65(secretKey: Uint8Array, payload: Uint8Array): Uint8Array {
  const crypto = nodeMlDsaCrypto();
  if (crypto && secretKey.byteLength === ML_DSA_65_SEED_BYTES) {
    const publicKey = ml_dsa65.keygen(secretKey).publicKey;
    const privateKey = crypto.createPrivateKey({
      key: {
        kty: "AKP", alg: "ML-DSA-65",
        pub: encodeBase64Url(publicKey), priv: encodeBase64Url(secretKey),
      },
      format: "jwk",
    });
    return new Uint8Array(crypto.sign(null, payload, privateKey));
  }
  // Expanded 4032-byte operator keys cannot be imported into Node's seed-based
  // JWK form, so signing stays on the same FIPS 204 noble implementation.
  // Deterministic signing keeps two builds of the same inputs byte-identical.
  return ml_dsa65.sign(payload, expandedSecret(secretKey), { extraEntropy: false });
}

/** New operator keys default to seeds. Expanded keys support deterministic builds. */
export function generateMlDsa65KeyPair(
  seed?: Uint8Array, format: "seed" | "expanded" = "seed",
): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (format === "expanded") return ml_dsa65.keygen(seed);
  const native = nodeMlDsaCrypto();
  if (native && !seed) {
    const pair = native.generateKeyPairSync("ml-dsa-65");
    const exported = pair.publicKey.export({ format: "jwk" });
    if (!exported.pub) throw new Error("Native ML-DSA-65 public key export failed");
    const publicKey = decodeBase64Url(exported.pub);
    const { priv } = pair.privateKey.export({ format: "jwk" });
    if (!priv) throw new Error("Native ML-DSA-65 private key export failed");
    return { publicKey, secretKey: decodeBase64Url(priv) };
  }
  const secretKey = seed ? Uint8Array.from(seed) : crypto.getRandomValues(new Uint8Array(ML_DSA_65_SEED_BYTES));
  return { publicKey: ml_dsa65.keygen(secretKey).publicKey, secretKey };
}

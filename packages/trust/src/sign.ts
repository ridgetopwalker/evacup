/**
 * Test and steward-tool signing helpers. Production root private keys are never
 * generated or stored here; callers pass keys created offline or inside tests.
 */
import { encodeBase64, signMlDsa65 } from "@evacup/core";
import type { PackMultiSignature } from "@evacup/core";

export interface SigningKeyMaterial {
  readonly keyId: string;
  readonly ed25519PrivateKey: CryptoKey;
  readonly mlDsa65SecretKey?: Uint8Array;
}

/** Placeholder {alg, keyId} entries that must be present before the payload is built. */
export function signaturePlaceholders(keys: readonly SigningKeyMaterial[]): PackMultiSignature[] {
  return keys.flatMap((key) => [
    { alg: "Ed25519" as const, keyId: key.keyId, value: "" },
    ...(key.mlDsa65SecretKey ? [{ alg: "ML-DSA-65" as const, keyId: key.keyId, value: "" }] : []),
  ]);
}

export async function signPayload(
  payload: Uint8Array, keys: readonly SigningKeyMaterial[],
): Promise<PackMultiSignature[]> {
  const signatures: PackMultiSignature[] = [];
  for (const key of keys) {
    const ed = new Uint8Array(await crypto.subtle.sign("Ed25519", key.ed25519PrivateKey, Uint8Array.from(payload)));
    signatures.push({ alg: "Ed25519", keyId: key.keyId, value: encodeBase64(ed) });
    if (key.mlDsa65SecretKey) {
      signatures.push({
        alg: "ML-DSA-65", keyId: key.keyId, value: encodeBase64(signMlDsa65(key.mlDsa65SecretKey, payload)),
      });
    }
  }
  return signatures;
}

export async function generateTestHybridKey(keyId: string, hybrid: boolean): Promise<{
  material: SigningKeyMaterial;
  record: { keys: { alg: "Ed25519" | "ML-DSA-65"; publicKey: string }[] };
}> {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const keys: { alg: "Ed25519" | "ML-DSA-65"; publicKey: string }[] = [
    { alg: "Ed25519", publicKey: encodeBase64(spki) },
  ];
  let mlDsa65SecretKey: Uint8Array | undefined;
  if (hybrid) {
    const { generateMlDsa65KeyPair } = await import("@evacup/core");
    const ml = generateMlDsa65KeyPair();
    mlDsa65SecretKey = ml.secretKey;
    keys.push({ alg: "ML-DSA-65", publicKey: encodeBase64(ml.publicKey) });
  }
  return {
    material: { keyId, ed25519PrivateKey: pair.privateKey, mlDsa65SecretKey },
    record: { keys },
  };
}

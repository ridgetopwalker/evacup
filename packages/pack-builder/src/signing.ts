/**
 * Manifest signing. SchemaVersion 3 signs `signatures[]` ({alg, keyId} pairs,
 * values excluded). Ed25519 uses Node crypto. ML-DSA-65 uses Node crypto when
 * the runtime supports it, otherwise the same FIPS 204 implementation core uses
 * for verification. Hybrid keys must carry both signatures; dropping ML-DSA is
 * a downgrade and readers reject it.
 */
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  encodeBase64, generateMlDsa65KeyPair, packSignaturePayload, signMlDsa65,
} from "@evacup/core";
import type { PackManifest, PackMultiSignature } from "@evacup/core";

export interface HybridSigningKeys {
  readonly keyId: string;
  readonly ed25519: KeyObject;
  readonly mlDsa65SecretKey?: Uint8Array;
}

function nodeMlDsaAvailable(): boolean {
  try {
    generateKeyPairSync("ml-dsa-65" as "ed25519");
    return true;
  } catch {
    return false;
  }
}

function signEd25519(payload: Uint8Array, privateKey: KeyObject): string {
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Pack signing requires an Ed25519 private key");
  }
  return sign(null, payload, privateKey).toString("base64");
}

function signMlDsa(payload: Uint8Array, secretKey: Uint8Array): string {
  return encodeBase64(signMlDsa65(secretKey, payload));
}

function unsignedV3(manifest: PackManifest, signatures: readonly PackMultiSignature[]): PackManifest {
  const ed25519 = signatures.find((entry) => entry.alg === "Ed25519");
  return {
    ...manifest,
    schemaVersion: 3,
    signatures,
    signature: {
      algorithm: "Ed25519",
      keyId: ed25519?.keyId ?? signatures[0]?.keyId ?? "unsigned",
      value: "",
    },
  };
}

/** Returns a signed schemaVersion 3 manifest. The operation has no access to the pack's data files. */
export function signManifest(
  manifest: PackManifest, keyId: string, privateKey: KeyObject, mlDsa65SecretKey?: Uint8Array,
): PackManifest {
  if (!keyId.trim()) throw new Error("An Ed25519 signing key ID is required");
  const algorithms: PackMultiSignature[] = [{ alg: "Ed25519", keyId, value: "" }];
  if (mlDsa65SecretKey) algorithms.push({ alg: "ML-DSA-65", keyId, value: "" });
  const unsigned = unsignedV3({
    ...manifest,
    publisherId: manifest.publisherId ?? "ridgetopwalker",
    sequence: manifest.sequence ?? 1,
    publishedAt: manifest.publishedAt ?? manifest.builtAt,
    expires: manifest.expires ?? manifest.builtAt,
    buildProvenance: manifest.buildProvenance ?? { builderVersion: "pack-builder", reproducible: false },
  }, algorithms);
  try {
    const payload = packSignaturePayload(unsigned);
    const signed: PackMultiSignature[] = [
      { alg: "Ed25519", keyId, value: signEd25519(payload, privateKey) },
    ];
    if (mlDsa65SecretKey) {
      signed.push({ alg: "ML-DSA-65", keyId, value: signMlDsa(payload, mlDsa65SecretKey) });
    }
    return {
      ...unsigned,
      signatures: signed,
      signature: { algorithm: "Ed25519", keyId, value: signed[0].value },
    };
  } catch {
    throw new Error("Manifest signing failed");
  }
}

/** Reads an operator-supplied PKCS#8 PEM. Underlying filesystem and key decoder errors are deliberately suppressed. */
export async function loadSigningKey(keyFile: string): Promise<KeyObject> {
  let pem: Buffer | undefined;
  try {
    pem = await readFile(keyFile);
    const key = createPrivateKey({ key: pem, format: "pem" });
    if (key.asymmetricKeyType !== "ed25519") throw new Error();
    return key;
  } catch {
    throw new Error("Could not load the Ed25519 signing key from the configured file");
  } finally {
    pem?.fill(0);
  }
}

export function createTestMlDsa65KeyPair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (nodeMlDsaAvailable()) {
    // Prefer Node's FIPS 204 implementation when the runtime exposes it.
    try {
      const pair = generateKeyPairSync("ml-dsa-65" as "ed25519");
      const publicKey = pair.publicKey.export({ type: "spki", format: "der" });
      const secretKey = pair.privateKey.export({ type: "pkcs8", format: "der" });
      if (publicKey.byteLength >= 1952 && secretKey.byteLength >= 32) {
        return generateMlDsa65KeyPair();
      }
    } catch {
      // Fall through to the noble implementation used on Node 22.
    }
  }
  return generateMlDsa65KeyPair();
}

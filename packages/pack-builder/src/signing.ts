/**
 * Manifest signing. SchemaVersion 3 signs `signatures[]` ({alg, keyId} pairs,
 * values excluded). Ed25519 uses Node crypto. ML-DSA-65 uses Node's native
 * `ml-dsa-65` for seeds on supported runtimes. Expanded keys and older
 * runtimes use the FIPS 204 implementation in `@noble/post-quantum`.
 * Hybrid keys must carry both signatures; dropping ML-DSA is a downgrade and
 * readers reject it.
 */
import { createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  decodeBase64Exact, encodeBase64, packSignaturePayload, parsePackManifest, signMlDsa65,
} from "@evacup/core";
import type { PackManifest, PackMultiSignature } from "@evacup/core";

function signEd25519(payload: Uint8Array, privateKey: KeyObject): string {
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Pack signing requires an Ed25519 private key");
  }
  return sign(null, payload, privateKey).toString("base64");
}

function unsignedV3(manifest: PackManifest, signatures: readonly PackMultiSignature[]): PackManifest {
  const ed25519 = signatures.find((entry) => entry.alg === "Ed25519");
  return {
    ...manifest,
    _type: "evacup-pack-manifest", specVersion: 1, schemaVersion: 3,
    signatures,
    signature: {
      algorithm: "Ed25519",
      keyId: ed25519?.keyId ?? signatures[0]?.keyId ?? "unsigned",
      value: "",
    },
  };
}

export interface SignManifestOptions {
  readonly publisherId: string;
  readonly sequence: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly requireHybrid?: boolean;
}

/** Returns a signed schemaVersion 3 manifest. The operation has no access to the pack's data files. */
export function signManifest(
  manifest: PackManifest, keyId: string, privateKey: KeyObject, mlDsa65SecretKey: Uint8Array | undefined,
  options: SignManifestOptions,
): PackManifest {
  if (!keyId.trim()) throw new Error("An Ed25519 signing key ID is required");
  if (!options.publisherId.trim()) throw new Error("A publisherId is required");
  if (!Number.isSafeInteger(options.sequence) || options.sequence < 1) {
    throw new Error("A positive sequence is required");
  }
  if (!mlDsa65SecretKey) {
    throw new Error("Hybrid signing requires an ML-DSA-65 secret key");
  }
  if (options.requireHybrid === false) {
    throw new Error("SchemaVersion 3 signing cannot drop ML-DSA-65");
  }
  const algorithms: PackMultiSignature[] = [{ alg: "Ed25519", keyId, value: "" }];
  if (mlDsa65SecretKey) algorithms.push({ alg: "ML-DSA-65", keyId, value: "" });
  const unsigned = unsignedV3({
    ...manifest,
    publisherId: options.publisherId,
    sequence: options.sequence,
    publishedAt: options.publishedAt,
    expires: options.expires,
    buildProvenance: manifest.buildProvenance ?? { builderVersion: "pack-builder", reproducible: false },
  }, algorithms);
  if (!parsePackManifest(unsigned)) throw new Error("Invalid release manifest");
  try {
    const payload = packSignaturePayload(unsigned);
    const signed: PackMultiSignature[] = [
      { alg: "Ed25519", keyId, value: signEd25519(payload, privateKey) },
    ];
    if (mlDsa65SecretKey) {
      signed.push({ alg: "ML-DSA-65", keyId, value: encodeBase64(signMlDsa65(mlDsa65SecretKey, payload)) });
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

/** Reads an ML-DSA-65 seed or expanded key in raw, hex or standard base64 form. */
export async function loadMlDsa65SecretKey(keyFile: string): Promise<Uint8Array> {
  let bytes: Buffer | undefined;
  try {
    bytes = await readFile(keyFile);
    if (bytes.byteLength === 32 || bytes.byteLength === 4032) return new Uint8Array(bytes);
    const text = bytes.toString("utf8").trim();
    if ((text.length === 64 || text.length === 8064) && /^[a-f0-9]+$/i.test(text)) {
      return Buffer.from(text, "hex");
    }
    const decoded = decodeBase64Exact(text, 32) ?? decodeBase64Exact(text, 4032);
    if (!decoded) throw new Error();
    return decoded;
  } catch {
    throw new Error("Could not load the ML-DSA-65 signing key from the configured file");
  } finally {
    bytes?.fill(0);
  }
}

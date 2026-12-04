import { createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { packSignaturePayload } from "@evacup/core";
import type { PackManifest } from "@evacup/core";

/** Returns a signed manifest. The operation has no access to the pack's data files. */
export function signManifest(manifest: PackManifest, keyId: string, privateKey: KeyObject): PackManifest {
  if (!keyId.trim()) throw new Error("An Ed25519 signing key ID is required");
  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Pack signing requires an Ed25519 private key");
  }
  const unsigned: PackManifest = { ...manifest, signature: { algorithm: "Ed25519", keyId, value: "" } };
  try {
    const value = sign(null, packSignaturePayload(unsigned), privateKey).toString("base64");
    return { ...unsigned, signature: { ...unsigned.signature, value } };
  } catch {
    throw new Error("Ed25519 manifest signing failed");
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

/**
 * Ed25519 manifest signing. The signature covers the manifest's signed fields
 * (core `packSignaturePayload`), which include each file's SHA-256, so it also
 * vouches for every file. Readers check it against the trusted public keys bundled
 * in core (keys/trusted-pack-keys.json).
 */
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
  // Sign with the final key ID in place and an empty value, then fill in the value.
  const unsigned: PackManifest = { ...manifest, signature: { algorithm: "Ed25519", keyId, value: "" } };
  try {
    const value = sign(null, packSignaturePayload(unsigned), privateKey).toString("base64");
    return { ...unsigned, signature: { ...unsigned.signature, value } };
  } catch {
    // Errors are replaced with a fixed message so no key detail reaches logs.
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
    // Wipe the PEM bytes from memory once the key object exists (or loading failed).
    pem?.fill(0);
  }
}

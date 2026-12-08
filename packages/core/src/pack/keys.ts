import bundledKeys from "../../keys/trusted-pack-keys.json" with { type: "json" };
import type { TrustedPackKey } from "../types.js";
import { isTimestamp } from "../validation.js";

/** Imports the bundled public keys, or an independently supplied trust list. */
export async function loadTrustedPackKeys(
  entries: readonly TrustedPackKey[] = bundledKeys as TrustedPackKey[],
): Promise<ReadonlyMap<string, CryptoKey>> {
  // Fail on any malformed or duplicate entry instead of skipping it: a silently
  // dropped key would make valid packs look forged, and a duplicate key ID would
  // make it unclear which key verifies a pack.
  const keys = new Map<string, CryptoKey>();
  for (const entry of entries) {
    if (entry.algorithm !== "Ed25519" || !entry.keyId.trim() || !isTimestamp(entry.createdAt)
      || !entry.purpose.trim() || keys.has(entry.keyId)) {
      throw new Error("Invalid or duplicate trusted pack key entry");
    }
    try {
      const spki = Uint8Array.from(atob(entry.publicKeySpkiBase64), (character) => character.charCodeAt(0));
      keys.set(entry.keyId, await crypto.subtle.importKey("spki", spki, "Ed25519", false, ["verify"]));
    } catch {
      throw new Error("Invalid Ed25519 public key in pack trust list");
    }
  }
  return keys;
}

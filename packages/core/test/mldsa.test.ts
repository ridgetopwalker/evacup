import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
  createHybridPackVerifier, defaultMlDsa65Verifier, generateMlDsa65KeyPair, nativeMlDsa65Available,
  packSignaturePayload, signMlDsa65,
} from "../src/index.js";
import type { PackManifest } from "../src/index.js";

const payload = new TextEncoder().encode("evacup-ml-dsa-interop");

describe("ML-DSA-65 runtime verification", () => {
  it("verifies noble signatures with the default verifier and interoperates with native Node when present", async () => {
    let available = false;
    try {
      generateKeyPairSync("ml-dsa-65");
      available = true;
    } catch {
      // Older Node releases use the portable implementation.
    }
    expect(nativeMlDsa65Available()).toBe(available);
    const pair = generateMlDsa65KeyPair();
    expect(pair.secretKey).toHaveLength(32);
    const expanded = ml_dsa65.keygen(pair.secretKey).secretKey;
    const nobleSignature = ml_dsa65.sign(payload, expanded, { extraEntropy: false });
    expect(await defaultMlDsa65Verifier(pair.publicKey, payload, nobleSignature)).toBe(true);
    expect(ml_dsa65.verify(nobleSignature, payload, pair.publicKey)).toBe(true);

    const seed = new Uint8Array(32).fill(7);
    const seeded = generateMlDsa65KeyPair(seed);
    const nativeOrNoble = signMlDsa65(seeded.secretKey, payload);
    expect(await defaultMlDsa65Verifier(seeded.publicKey, payload, nativeOrNoble)).toBe(true);
    expect(ml_dsa65.verify(nativeOrNoble, payload, seeded.publicKey)).toBe(true);
    expect(ml_dsa65.verify(signMlDsa65(pair.secretKey, payload), payload, pair.publicKey)).toBe(true);
    expect(signMlDsa65(expanded, payload)).toEqual(nobleSignature);
  });

  it("verifies the shared schemaVersion 3 fixture with the default hybrid verifier", async () => {
    const packV3 = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/pack-manifest-v3.v1.json", import.meta.url), "utf8"));
    const manifest = packV3.cases.find((entry: { id: string }) => entry.id === "v3-hybrid-valid").input.manifest as PackManifest;
    const verifier = createHybridPackVerifier([packV3.trustedKey]);
    expect(await verifier(packSignaturePayload(manifest), manifest)).toBe(true);
  });
});

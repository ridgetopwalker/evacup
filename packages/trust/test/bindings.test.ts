import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Zone } from "@evacup/core";
import {
  directoryPayload, generateTestHybridKey, mergeOverlay, overlayPayload, parseCatalog, parseDirectory, parseOverlay,
  parseRoot, rootPayload, sha256Hex, signaturePlaceholders, signPayload, verifyDirectory, verifyOverlay, verifyRoot,
} from "../src/index.js";
import type {
  CatalogSnapshot, OverlayDocument, RevokedKeys, RootMetadata, TrustDirectory,
} from "../src/index.js";

const { root, directory, revocations, catalog, now }: {
  root: RootMetadata; directory: TrustDirectory; revocations: RevokedKeys; catalog: CatalogSnapshot; now: string;
} = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/trust.v1.json", import.meta.url), "utf8"));

describe("signed metadata bindings", () => {
  it("authenticates every enumerable root key including __proto__ and requires own role keys", async () => {
    const changed = { ...root, keys: { ...root.keys, ["__proto__"]: root.keys["root-a"] } };
    expect(parseRoot(changed)).toBeTruthy();
    const signed = JSON.parse(new TextDecoder().decode(rootPayload(changed)));
    expect(Object.hasOwn(signed.keys, "__proto__")).toBe(true);
    await expect(verifyRoot(changed, { now })).rejects.toMatchObject({ code: "threshold" });
    for (const role of Object.keys(root.roles)) {
      const roles = { ...root.roles, [role]: { threshold: 1, keyIds: ["constructor"] } };
      expect(parseRoot({ ...root, roles })).toBeNull();
    }
  });

  it("canonicalizes witness keys independently of member order and authenticates their values", async () => {
    const [witness] = directory.witnesses;
    const [key] = witness.keys;
    const reordered = { ...directory, witnesses: [{
      keys: [{ notAfter: key.notAfter, notBefore: key.notBefore,
        keys: key.keys.map(({ alg, publicKey }) => ({ publicKey, alg })), keyId: key.keyId }],
      displayName: witness.displayName, witnessId: witness.witnessId,
    }] };
    expect(directoryPayload(reordered)).toEqual(directoryPayload(directory));
    await expect(verifyDirectory(reordered, root, { now })).resolves.toBeTruthy();
    await expect(verifyDirectory({ ...directory, witnesses: [{ ...witness, displayName: "changed" }] }, root, { now }))
      .rejects.toMatchObject({ code: "threshold" });
    for (const invalid of [null, {}, { ...witness, keys: [] }, { ...witness, keys: [{ ...key, notAfter: "bad" }] }]) {
      expect(parseDirectory({ ...directory, witnesses: [invalid] })).toBeNull();
    }
  });

  it("rejects repeated pack IDs, index destinations and duplicate overlay references", () => {
    const ref = { overlayId: "a", sequence: 1, sha256: "a".repeat(64), bytes: 10 };
    const area = { areaId: "a", packId: "p", publisherId: "pub", sequence: 1, manifest: catalog.mirrors, overlays: [ref] };
    expect(parseCatalog({ ...catalog, areas: [area] })).toBeTruthy();
    for (const areas of [
      [area, { ...area, areaId: "b" }], [{ ...area, packId: "index.json" }],
      [{ ...area, overlays: [ref, { ...ref, sequence: 2 }] }],
    ]) expect(parseCatalog({ ...catalog, areas })).toBeNull();
  });
});

function zone(x: number): Zone {
  return {
    id: "z", hazard: "tsunami", sourceId: "src",
    geometry: { type: "Polygon", coordinates: [[[x, 1], [x + 1, 1], [x, 2], [x, 1]]] },
  };
}

async function replacementCase(replacements: unknown[], base = zone(1)) {
  const { record, material } = await generateTestHybridKey("overlay-signer", true);
  const publisher = directory.publishers[0];
  const replacementFiles = new Map<string, Uint8Array>();
  const operations = await Promise.all(replacements.map(async (replacement, i) => {
    const path = "zone-" + i + ".json";
    const bytes = new TextEncoder().encode(JSON.stringify({ zones: [replacement] }));
    replacementFiles.set(path, bytes);
    return { op: "replace-zone" as const, zoneId: "z", file: { path, sha256: await sha256Hex(bytes), bytes: bytes.length } };
  }));
  const unsigned: OverlayDocument = {
    _type: "evacup-overlay", specVersion: 1, overlayId: "update", packId: "pack", baseSequenceMin: 1,
    sequence: 1, publisherId: publisher.publisherId, publishedAt: now, expires: directory.expires,
    operations, signatures: signaturePlaceholders([material]),
  };
  const document = { ...unsigned, operations, signatures: await signPayload(overlayPayload(unsigned), [material]) };
  const zones = { zones: [base] };
  const verify = () => verifyOverlay(document, {
    directory: { ...directory, publishers: [{
      ...publisher, scopes: [{ type: "bbox", bounds: [0, 0, 5, 5] }],
      keys: [{ ...publisher.keys[0], keyId: material.keyId, keys: record.keys }],
    }] },
    revocations, root, zones, packId: "pack", baseSequence: 1, replacementFiles, options: { now },
  });
  return { verify, document, zones };
}

describe("overlay replacements", () => {
  it("rejects duplicate targets even when the last geometry is in scope", async () => {
    const { verify } = await replacementCase([zone(7), zone(1)]);
    await expect(verify()).rejects.toMatchObject({ code: "overlay-invalid" });
  });

  it("checks the original and replacement zone against the same authority", async () => {
    for (const [from, to] of [[7, 1], [1, 7]]) {
      const { verify } = await replacementCase([zone(to)], zone(from));
      await expect(verify()).rejects.toMatchObject({ code: "out-of-scope" });
    }
  });

  it("rejects malformed polygons, invalid metadata and changes that disable hazard checks", async () => {
    for (const change of [
      { geometry: { type: "Polygon", coordinates: [] } }, { hazard: "invalid" }, { hazard: "flood" },
      { sourceId: "unknown" }, { zoneSemantics: "unknown" }, { outsideHazard: true }, { tsunamiSource: "invalid" },
    ]) {
      const { verify } = await replacementCase([{ ...zone(1), ...change }]);
      await expect(verify()).rejects.toMatchObject({ code: "overlay-zone-file" });
    }
  });

  it("merges only an immutable verification result with the authorized target", async () => {
    const { verify, zones, document } = await replacementCase([zone(2)]);
    const result = await verify();
    document.operations.splice(0);
    expect(mergeOverlay({ points: [], zones }, result).zones.zones).toEqual([zone(2)]);
    expect(Object.isFrozen(result.replacementZones.zones[0].geometry.coordinates)).toBe(true);
    expect(() => mergeOverlay({ points: [], zones }, { ...result })).toThrow(/not verified/);
    expect(() => mergeOverlay({ points: [], zones: { zones: [zone(8)] } }, result)).toThrow(/not verified/);
  });

  it("rejects case aliases and file/directory collisions within one overlay", async () => {
    const { document } = await replacementCase([zone(2)]);
    const op = document.operations[0];
    if (op.op !== "replace-zone") throw new Error("Missing operation");
    for (const path of ["zone-0.json", "Zone-0.json", "ZONE-0.json/child", "Update.json", "Manifest.json"]) {
      const extra = { ...op, zoneId: "other", file: { ...op.file, path } };
      expect(parseOverlay({ ...document, operations: [extra, op] }), path).toBeNull();
    }
  });
});

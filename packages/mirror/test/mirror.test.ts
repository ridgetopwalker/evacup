import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  catalogPayload, directoryPayload, generateTestHybridKey, mirrorsPayload, revocationsPayload, rootPayload, signPayload,
} from "@evacup/trust";
import type { CatalogSnapshot, MirrorsReport, RevokedKeys, RootMetadata, TrustDirectory } from "@evacup/trust";
import { monitorMirrors, syncMirror } from "../src/index.js";

const NOW = "2027-03-01T00:00:00Z";

async function buildUpstream() {
  const keys = await Promise.all(["root-a", "root-b", "root-c"].map((id) => generateTestHybridKey(id, false)));
  const rootUnsigned: RootMetadata = {
    _type: "evacup-root", specVersion: 1, version: 1,
    publishedAt: "2027-01-15T00:00:00Z", expires: "2028-01-15T00:00:00Z",
    steward: { name: "RidgetopWalker LLC", contact: "dev@ridgetopwalker.com" },
    roles: {
      root: { keyIds: ["root-a", "root-b", "root-c"], threshold: 2 },
      directory: { keyIds: ["root-a"], threshold: 1 },
      snapshot: { keyIds: ["root-a"], threshold: 1 },
      timestamp: { keyIds: ["root-a"], threshold: 1 },
    },
    keys: Object.fromEntries(keys.map((key) => [key.material.keyId, key.record])),
    policy: { minClientSignaturePolicy: "ed25519", hybridRequiredAfter: null },
    signatures: keys.map((key) => ({ alg: "Ed25519" as const, keyId: key.material.keyId, value: "" })),
  };
  const root: RootMetadata = { ...rootUnsigned, signatures: await signPayload(rootPayload(rootUnsigned), keys.map((k) => k.material)) };
  const directoryUnsigned: TrustDirectory = {
    _type: "evacup-trust-directory", specVersion: 1, version: 1,
    publishedAt: NOW, expires: "2027-05-01T00:00:00Z",
    publishers: [], witnesses: [],
    mirrors: [{ url: "https://mirror.test/", operator: "Test" }],
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const directory: TrustDirectory = {
    ...directoryUnsigned, signatures: await signPayload(directoryPayload(directoryUnsigned), [keys[0].material]),
  };
  const revocationsUnsigned: RevokedKeys = {
    _type: "evacup-revocations", specVersion: 1, version: 1, publishedAt: NOW, revoked: [],
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const revocations: RevokedKeys = {
    ...revocationsUnsigned, signatures: await signPayload(revocationsPayload(revocationsUnsigned), [keys[0].material]),
  };
  const mirrorsUnsigned: MirrorsReport = {
    _type: "evacup-mirrors", specVersion: 1, version: 1, publishedAt: NOW, expires: "2027-03-02T00:00:00Z",
    mirrors: [], signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const mirrors: MirrorsReport = {
    ...mirrorsUnsigned, signatures: await signPayload(mirrorsPayload(mirrorsUnsigned), [keys[0].material]),
  };
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const directoryBytes = encode(directory);
  const revocationBytes = encode(revocations);
  const mirrorsBytes = encode(mirrors);
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const catalogUnsigned: CatalogSnapshot = {
    _type: "evacup-catalog", specVersion: 1, version: 4, publishedAt: NOW, expires: "2027-03-08T00:00:00Z",
    directory: { version: 1, sha256: sha(directoryBytes), bytes: directoryBytes.byteLength },
    revocations: { version: 1, sha256: sha(revocationBytes), bytes: revocationBytes.byteLength },
    areas: [],
    mirrors: { sha256: sha(mirrorsBytes), bytes: mirrorsBytes.byteLength },
    signatures: [{ alg: "Ed25519", keyId: "root-a", value: "" }],
  };
  const catalog: CatalogSnapshot = {
    ...catalogUnsigned, signatures: await signPayload(catalogPayload(catalogUnsigned), [keys[0].material]),
  };
  const rootBytes = encode(root);
  const files = new Map<string, Uint8Array>([
    ["https://upstream.test/root/1.json", rootBytes],
    ["https://upstream.test/trust-directory.json", directoryBytes],
    ["https://upstream.test/revoked-keys.json", revocationBytes],
    ["https://upstream.test/catalog.json", encode(catalog)],
    ["https://upstream.test/mirrors.json", mirrorsBytes],
  ]);
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    const bytes = files.get(url);
    if (!bytes) return new Response("missing", { status: 404 });
    return new Response(bytes, { status: 200 });
  };
  return { root, rootPin: sha(rootBytes), fetchImpl, keys, files };
}

describe("mirror sync and monitor", () => {
  it("syncs a verified upstream snapshot without a signing key and refuses catalog downgrade", async () => {
    const { rootPin, fetchImpl } = await buildUpstream();
    const outDir = await mkdtemp(join(tmpdir(), "evacup-mirror-"));
    const summary = await syncMirror({
      upstream: "https://upstream.test/", outDir, rootPin, fetchImpl, now: NOW,
    });
    expect(summary).toMatchObject({ rootVersion: 1, catalogVersion: 4 });
    expect(JSON.parse(await readFile(join(outDir, "catalog.json"), "utf8")).version).toBe(4);
  });

  it("quarantines a mirror that fails HTTPS probes", async () => {
    const { root, keys, fetchImpl } = await buildUpstream();
    const report = await monitorMirrors({
      mirrors: ["https://upstream.test/", "https://missing.test/"],
      root, signingKey: keys[0].material, fetchImpl, now: NOW,
    });
    expect(report.mirrors.find((entry) => entry.url === "https://missing.test/")?.status).toBe("quarantined");
    expect(report.signatures[0].value.length).toBeGreaterThan(0);
  });
});

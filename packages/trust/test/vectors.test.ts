import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createHybridPackVerifier, createPackReader, packSignaturePayload } from "@evacup/core";
import type { PackManifest } from "@evacup/core";
import {
  mergeOverlay, verifyCatalog, verifyDirectory, verifyOverlay, verifyRevocations, verifyRoot, verifyRootRotation,
} from "../src/index.js";
import type { ZoneSet } from "@evacup/core";

const trust = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/trust.v1.json", import.meta.url), "utf8"));
const packV3 = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/pack-manifest-v3.v1.json", import.meta.url), "utf8"));

async function runTrust(entry: { input: Record<string, unknown> }): Promise<boolean> {
  const now = trust.now as string;
  const input = entry.input;
  if (input.kind === "root") {
    await verifyRoot(input.document, { now });
    return true;
  }
  if (input.kind === "root-rotation") {
    await verifyRootRotation(input.current as never, input.next, { now });
    return true;
  }
  if (input.kind === "directory") {
    await verifyDirectory(input.document, input.root as never, { now });
    return true;
  }
  if (input.kind === "revocations") {
    await verifyRevocations(input.document, input.root as never, { now });
    return true;
  }
  if (input.kind === "catalog") {
    await verifyCatalog(input.document, input.root as never, { now });
    return true;
  }
  if (input.kind === "overlay" || input.kind === "overlay-merge") {
    const document = input.document as { packId?: string };
    const overlay = await verifyOverlay(input.document, {
      directory: input.directory as never,
      revocations: input.revocations as never,
      packId: (input.packId as string | undefined) ?? document.packId ?? "",
      baseSequence: input.baseSequence as number,
      root: (input.root as never) ?? trust.root,
      basePoints: ((input.basePoints ?? input.points) as { id: string; coordinates: [number, number] }[] | undefined)?.map((point) => ({
        id: point.id, coordinates: point.coordinates, kind: "assembly-area", sourceId: "src",
      })) ?? [],
      zones: input.zones as ZoneSet | undefined,
      options: { now },
    });
    if (input.kind === "overlay-merge") {
      mergeOverlay(
        { points: [], zones: input.zones as ZoneSet },
        overlay,
      );
    }
    return true;
  }
  throw new Error("Unknown trust vector kind");
}

describe("golden trust vectors", () => {
  for (const entry of trust.cases) {
    it(entry.id, async () => {
      if (entry.expected.ok) await expect(runTrust(entry)).resolves.toBe(true);
      else await expect(runTrust(entry)).rejects.toMatchObject({ code: entry.expected.reason });
    });
  }
});

describe("golden pack-manifest-v3 vectors", () => {
  for (const entry of packV3.cases) {
    it(entry.id, async () => {
      const manifest = entry.input.manifest as PackManifest;
      const key = entry.input.keyId
        ? { ...packV3.trustedKey, keyId: entry.input.keyId }
        : packV3.trustedKey;
      const verifier = createHybridPackVerifier([key]);
      const reader = createPackReader({
        async getBytes() { return new TextEncoder().encode(JSON.stringify(manifest)); },
        async getRange() { return new Uint8Array(); },
      }, {
        verifyHybrid: verifier,
        minimumSequence: entry.input.minimumSequence,
      });
      if (entry.expected.ok) {
        await expect(reader.readManifest()).resolves.toMatchObject({ schemaVersion: 3 });
      } else if (entry.expected.reason === "rollback") {
        await expect(reader.readManifest()).rejects.toThrow(/trusted minimum/);
        await expect(verifier(packSignaturePayload(manifest), manifest)).resolves.toBe(true);
      } else {
        await expect(reader.readManifest()).rejects.toMatchObject({ reason: entry.expected.reason });
      }
    });
  }
});

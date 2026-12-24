/**
 * Shared pack authorization inputs for mirror sync and monitor. Scope checks
 * include every zone geometry in the pack, and FIPS identity comes from Census
 * county GEOIDs in area-names.json when that file is present.
 */
import {
  createEd25519Verifier, createHybridPackVerifier, createPackReader, loadTrustedPackKeys, packFipsCodes,
} from "@evacup/core";
import type { PackManifest, PackReader, PackSource, SafePoint, ZoneSet } from "@evacup/core";
import { authorizationZones, authorizePack } from "@evacup/trust";
import type { CatalogArea, RevokedKeys, RootMetadata, TrustDirectory } from "@evacup/trust";

export interface AuthorizedPackContents {
  readonly zones: ZoneSet;
  readonly points: readonly SafePoint[];
  readonly fips: readonly string[];
}

export function memoryPackSource(files: Map<string, Uint8Array>): PackSource {
  return {
    async getBytes(path) {
      const bytes = files.get(path);
      if (!bytes) throw new Error("Missing " + path);
      return bytes;
    },
    async getRange(path, start, endExclusive) {
      return (await this.getBytes(path)).slice(start, endExclusive);
    },
  };
}

export async function readerOptionsForPack(
  manifest: PackManifest, directory: TrustDirectory,
) {
  if (manifest.schemaVersion !== 3) {
    return { verifySignature: createEd25519Verifier(await loadTrustedPackKeys()), allowUnsigned: false };
  }
  const publisher = directory.publishers.find((entry) => entry.publisherId === manifest.publisherId);
  const trusted = (publisher?.keys ?? [])
    .filter((key) => manifest.signatures?.some((signature) => signature.keyId === key.keyId))
    .map((key) => ({ keyId: key.keyId, keys: key.keys }));
  if (trusted.length === 0) {
    throw new Error("Pack " + manifest.packId + " has no directory keys for signature verification");
  }
  return { verifyHybrid: createHybridPackVerifier(trusted) };
}

export async function loadPackAuthorizationInputs(reader: PackReader): Promise<AuthorizedPackContents> {
  const zones = await reader.loadZones();
  const floodZones = reader.loadFloodZones ? await reader.loadFloodZones() : undefined;
  const points = await reader.loadSafePoints();
  const areaNames = reader.loadAreaNames ? await reader.loadAreaNames() : undefined;
  return {
    zones: authorizationZones(zones, floodZones),
    points,
    fips: packFipsCodes(areaNames),
  };
}

export async function authorizeMirroredPack(
  reader: PackReader,
  manifest: PackManifest,
  input: {
    directory: TrustDirectory;
    revocations: RevokedKeys;
    root: RootMetadata;
    catalogArea: CatalogArea;
    now: string;
    requireFresh: true;
  },
): Promise<AuthorizedPackContents> {
  if (manifest.packId !== input.catalogArea.packId) {
    throw new Error("Catalog packId does not match the manifest for " + input.catalogArea.packId);
  }
  if (manifest.distribution === "local-only") {
    throw new Error("Pack " + manifest.packId + " is local-only");
  }
  if (input.requireFresh && manifest.schemaVersion === 3 && manifest.expires
    && Date.parse(manifest.expires) < Date.parse(input.now)) {
    throw new Error("Pack " + manifest.packId + " is expired");
  }
  const contents = await loadPackAuthorizationInputs(reader);
  if (manifest.schemaVersion === 3) {
    if (!await reader.verifySignature(manifest)) {
      throw new Error("Pack signature is invalid for " + manifest.packId);
    }
    await authorizePack(manifest, {
      directory: input.directory,
      revocations: input.revocations,
      root: input.root,
      catalogArea: input.catalogArea,
      zones: contents.zones,
      points: contents.points,
      fips: contents.fips,
      options: { now: input.now },
    });
  } else if (!await reader.verifySignature(manifest)) {
    throw new Error("Legacy pack signature is invalid for " + manifest.packId);
  }
  return contents;
}

export async function openVerifiedPack(
  files: Map<string, Uint8Array>, directory: TrustDirectory,
): Promise<{ reader: PackReader; manifest: PackManifest }> {
  const preview = await createPackReader(memoryPackSource(files)).readManifest();
  const reader = createPackReader(memoryPackSource(files), await readerOptionsForPack(preview, directory));
  const manifest = await reader.readManifest();
  return { reader, manifest };
}

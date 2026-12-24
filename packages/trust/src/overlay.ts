/**
 * Signed overlay verification and merge. After merge, the 10 m official-point
 * border rule runs again so an overlay cannot add an official point deep inside
 * the hazard zone.
 */
import {
  classifyOfficialPoint, validHybridKeyIds,
} from "@evacup/core";
import type { AreaGeometry, SafePoint, ZoneSet } from "@evacup/core";
import { overlayPayload } from "./canonical.js";
import {
  findPublisher, findPublisherKey, keyIsInWindow, keyIsRevoked,
} from "./directory.js";
import { parseOverlay } from "./parse.js";
import { assertCapability, assertGeometryInScope } from "./scope.js";
import type {
  OverlayDocument, RevokedKeys, RootMetadata, TrustDirectory, TrustVerifyOptions,
} from "./types.js";
import { assertKeyMeetsPolicy, isExpired, sha256Hex, TrustError } from "./verify.js";

export async function verifyOverlay(
  value: unknown,
  input: {
    directory: TrustDirectory;
    revocations: RevokedKeys;
    packId: string;
    baseSequence: number;
    minimumOverlaySequence?: number;
    root?: RootMetadata;
    zones?: ZoneSet;
    points?: readonly SafePoint[];
    replacementFiles?: ReadonlyMap<string, Uint8Array>;
    options?: TrustVerifyOptions;
  },
): Promise<OverlayDocument> {
  const overlay = parseOverlay(value);
  if (!overlay) throw new TrustError("overlay-invalid", "Overlay is invalid");
  if (overlay.packId !== input.packId) {
    throw new TrustError("overlay-pack", "Overlay packId does not match the base pack");
  }
  const options = input.options ?? {};
  const now = options.now ?? new Date().toISOString();
  if (isExpired(overlay.expires, now)) throw new TrustError("overlay-expired", "Overlay is expired");
  if (overlay.baseSequenceMin > input.baseSequence) {
    throw new TrustError("overlay-base", "Overlay requires a newer base pack sequence");
  }
  if (input.minimumOverlaySequence !== undefined && overlay.sequence < input.minimumOverlaySequence) {
    throw new TrustError("overlay-rollback", "Overlay sequence is older than the trusted minimum");
  }
  const publisher = findPublisher(input.directory, overlay.publisherId);
  if (!publisher) throw new TrustError("publisher-unknown", "Overlay publisher is not in the directory");
  if (publisher.witnessRequired) {
    throw new TrustError("witness-required", "Publisher requires a witness co-signature");
  }
  const needsZones = overlay.operations.some((operation) => operation.op === "replace-zone");
  const needsPoints = overlay.operations.some((operation) =>
    operation.op === "upsert-point" || operation.op === "retire-point");
  if (needsPoints) assertCapability(publisher, "overlay:points");
  if (needsZones) assertCapability(publisher, "overlay:zones");

  const keyIds = [...new Set(overlay.signatures.map((signature) => signature.keyId))];
  if (keyIds.length === 0) throw new TrustError("overlay-unsigned", "Overlay is unsigned");
  for (const keyId of keyIds) {
    const key = findPublisherKey(publisher, keyId);
    if (!key) throw new TrustError("overlay-key", "Overlay key is not listed for the publisher");
    if (input.root) assertKeyMeetsPolicy(key.keys, input.root.policy, now);
    if (!keyIsInWindow(key, overlay.publishedAt)) {
      throw new TrustError("overlay-key-window", "Overlay key is outside its validity window");
    }
    if (keyIsRevoked(input.revocations, keyId, overlay.publishedAt)) {
      throw new TrustError("overlay-revoked", "Overlay key is revoked");
    }
    const valid = await validHybridKeyIds(
      overlayPayload(overlay), overlay.signatures, [{ keyId, keys: key.keys }], { mlDsaVerify: options.mlDsaVerify },
    );
    if (!valid.includes(keyId)) throw new TrustError("overlay-signature", "Overlay signature is invalid");
  }

  const points: Array<readonly [number, number]> = overlay.operations.flatMap((operation) =>
    operation.op === "upsert-point" ? [operation.point.coordinates] : []);
  if (input.points) {
    for (const operation of overlay.operations) {
      if (operation.op !== "retire-point") continue;
      const existing = input.points.find((point) => point.id === operation.id);
      if (!existing) throw new TrustError("overlay-retire", "Retired point is not in the base pack");
      points.push(existing.coordinates);
    }
  }
  let scopedZones: ZoneSet["zones"][number][] = [...(input.zones?.zones ?? [])];

  if (needsZones) {
    if (!input.replacementFiles) {
      throw new TrustError("overlay-zone-file", "Replacement zone files are required");
    }
    for (const operation of overlay.operations) {
      if (operation.op !== "replace-zone") continue;
      const bytes = input.replacementFiles.get(operation.file.path);
      if (!bytes) throw new TrustError("overlay-zone-file", "Replacement zone file is missing");
      if (bytes.byteLength !== operation.file.bytes || await sha256Hex(bytes) !== operation.file.sha256.toLowerCase()) {
        throw new TrustError("overlay-zone-hash", "Replacement zone file hash does not match");
      }
      const replacement = replacementZones(bytes, operation.zoneId);
      scopedZones = [
        ...scopedZones.filter((zone) => zone.id !== operation.zoneId),
        replacement,
      ];
    }
  }
  assertGeometryInScope(publisher, {
    points,
    zones: scopedZones.length > 0 ? { zones: scopedZones } : input.zones,
  });
  return overlay;
}

function replacementZones(bytes: Uint8Array, zoneId: string): ZoneSet["zones"][number] {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new TrustError("overlay-zone-file", "Replacement zone file is not valid JSON");
  }
  if (!value || typeof value !== "object" || !Array.isArray((value as { zones?: unknown }).zones)) {
    throw new TrustError("overlay-zone-file", "Replacement zone file is invalid");
  }
  const zone = (value as { zones: { id?: unknown; geometry?: AreaGeometry }[] }).zones
    .find((entry) => entry.id === zoneId);
  if (!zone?.geometry) throw new TrustError("overlay-zone-missing", "Replacement zone is missing from the supplied file");
  return zone as ZoneSet["zones"][number];
}

export function mergeOverlay(
  base: { points: readonly SafePoint[]; zones: ZoneSet },
  overlay: OverlayDocument,
  replacementZones?: ZoneSet,
): { points: SafePoint[]; zones: ZoneSet } {
  const points = new Map(base.points.map((point) => [point.id, point]));
  let zones = base.zones;
  for (const operation of overlay.operations) {
    if (operation.op === "retire-point") {
      if (!points.has(operation.id)) {
        throw new TrustError("overlay-retire", "Retired point is not in the base pack");
      }
      points.delete(operation.id);
    }
    if (operation.op === "upsert-point") {
      points.set(operation.point.id, {
        id: operation.point.id,
        coordinates: [operation.point.coordinates[0], operation.point.coordinates[1]],
        kind: operation.point.kind as SafePoint["kind"],
        sourceId: operation.point.sourceId ?? overlay.publisherId,
        name: operation.point.name,
      });
    }
    if (operation.op === "replace-zone") {
      if (!replacementZones) throw new TrustError("overlay-zone-file", "Replacement zone file is required");
      const replacement = replacementZones.zones.find((zone) => zone.id === operation.zoneId);
      if (!replacement) throw new TrustError("overlay-zone-missing", "Replacement zone is missing from the supplied file");
      if (!zones.zones.some((zone) => zone.id === operation.zoneId)) {
        throw new TrustError("overlay-zone-missing", "Base pack does not contain the zone being replaced");
      }
      zones = {
        zones: [
          ...zones.zones.filter((zone) => zone.id !== operation.zoneId),
          replacement,
        ],
      };
    }
  }
  const mergedPoints = [...points.values()];
  for (const point of mergedPoints) {
    if (classifyOfficialPoint(point.coordinates, zones.zones) === "danger") {
      throw new TrustError("overlay-hazard", "Overlay placed an official point more than 10 m inside the hazard");
    }
  }
  return { points: mergedPoints, zones };
}

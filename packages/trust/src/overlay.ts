/**
 * Signed overlay verification and merge. After merge, the 10 m official-point
 * border rule runs again so an overlay cannot add an official point deep inside
 * the hazard zone.
 *
 * Replacement zones used at merge time come only from the hash-verified file
 * bytes parsed here. Callers cannot supply a disconnected replacement set.
 */
import {
  classifyOfficialPoint, isZoneSet, validHybridKeyIds,
} from "@evacup/core";
import type { SafePoint, ZoneSet } from "@evacup/core";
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

const verifiedOverlay = Symbol("verified overlay");

/** Only verifyOverlay issues a result that mergeOverlay accepts. */
export interface VerifiedOverlay {
  readonly [verifiedOverlay]: true;
  readonly document: OverlayDocument;
  readonly replacementZones: ZoneSet;
}

// A structural copy cannot transfer verification to a different document or base.
const authorizedBases = new WeakMap<VerifiedOverlay, { points?: string; zones?: string }>();

function freezeJson(value: unknown): void {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeJson(child);
  }
}

export async function verifyOverlay(
  value: unknown,
  input: {
    directory: TrustDirectory;
    revocations: RevokedKeys;
    packId: string;
    baseSequence: number;
    root: RootMetadata;
    minimumOverlaySequence?: number;
    basePoints?: readonly SafePoint[];
    zones?: ZoneSet;
    sourceIds?: readonly string[];
    replacementFiles?: ReadonlyMap<string, Uint8Array>;
    fips?: readonly string[];
    options?: TrustVerifyOptions;
  },
): Promise<VerifiedOverlay> {
  const overlay = parseOverlay(structuredClone(value));
  const basePoints = structuredClone(input.basePoints);
  const baseZones = structuredClone(input.zones);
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
  if (needsPoints && !basePoints) {
    throw new TrustError("overlay-base-points", "Base pack points are required to verify overlay point operations");
  }
  if (needsZones && !baseZones) {
    throw new TrustError("overlay-base-zones", "Base pack zones are required to verify overlay zone replacements");
  }

  const keyIds = [...new Set(overlay.signatures.map((signature) => signature.keyId))];
  if (keyIds.length === 0) throw new TrustError("overlay-unsigned", "Overlay is unsigned");
  for (const keyId of keyIds) {
    const key = findPublisherKey(publisher, keyId);
    if (!key) throw new TrustError("overlay-key", "Overlay key is not listed for the publisher");
    assertKeyMeetsPolicy(key.keys, input.root.policy, now);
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

  const scopedPoints: Array<readonly [number, number]> = [];
  for (const operation of overlay.operations) {
    if (operation.op === "upsert-point") {
      scopedPoints.push(operation.point.coordinates);
      const existing = basePoints?.find((point) => point.id === operation.point.id);
      // Moving an existing point must stay in scope at both the old and new positions.
      if (existing) scopedPoints.push(existing.coordinates);
    }
    if (operation.op === "retire-point") {
      const existing = basePoints?.find((point) => point.id === operation.id);
      if (!existing) throw new TrustError("overlay-retire", "Retired point is not in the base pack");
      scopedPoints.push(existing.coordinates);
    }
  }

  const scopedZones: ZoneSet["zones"][number][] = [];
  const replacementZones: ZoneSet["zones"][number][] = [];

  if (needsZones) {
    if (!input.replacementFiles) {
      throw new TrustError("overlay-zone-file", "Replacement zone files are required");
    }
    for (const operation of overlay.operations) {
      if (operation.op !== "replace-zone") continue;
      const targets = baseZones!.zones.filter((zone) => zone.id === operation.zoneId);
      if (targets.length !== 1) throw new TrustError("overlay-zone-missing", "Expected exactly one base zone to replace");
      const file = input.replacementFiles.get(operation.file.path);
      if (!file) throw new TrustError("overlay-zone-file", "Replacement zone file is missing");
      const bytes = Uint8Array.from(file);
      if (bytes.byteLength !== operation.file.bytes || await sha256Hex(bytes) !== operation.file.sha256.toLowerCase()) {
        throw new TrustError("overlay-zone-hash", "Replacement zone file hash does not match");
      }
      const original = targets[0];
      const replacement = parseReplacementZone(bytes, operation.zoneId);
      if (replacement.hazard !== original.hazard || Boolean(replacement.outsideHazard) !== Boolean(original.outsideHazard)
        || !(input.sourceIds ?? [original.sourceId]).includes(replacement.sourceId)) {
        throw new TrustError("overlay-zone-file", "Replacement zone hazard or source is invalid");
      }
      replacementZones.push(replacement);
      scopedZones.push(original, replacement);
    }
  }
  assertGeometryInScope(publisher, {
    points: scopedPoints,
    zones: { zones: scopedZones },
    fips: input.fips,
  });
  const verified: VerifiedOverlay = {
    [verifiedOverlay]: true, document: overlay, replacementZones: { zones: replacementZones },
  };
  freezeJson(verified);
  authorizedBases.set(verified, {
    points: needsPoints ? JSON.stringify(basePoints) : undefined,
    zones: needsZones ? JSON.stringify(baseZones!.zones) : undefined,
  });
  return verified;
}

function parseReplacementZone(bytes: Uint8Array, zoneId: string): ZoneSet["zones"][number] {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new TrustError("overlay-zone-file", "Replacement zone file is not valid JSON");
  }
  if (!isZoneSet(value) || value.zones.length !== 1) {
    throw new TrustError("overlay-zone-file", "Replacement file must contain one valid zone");
  }
  const zone = value.zones[0];
  if (zone.id !== zoneId) throw new TrustError("overlay-zone-missing", "Replacement zone is missing from the supplied file");
  return zone;
}

export function mergeOverlay(
  base: { points: readonly SafePoint[]; zones: ZoneSet },
  verified: VerifiedOverlay,
): { points: SafePoint[]; zones: ZoneSet } {
  const authorized = authorizedBases.get(verified);
  if (!authorized || (authorized.points !== undefined && authorized.points !== JSON.stringify(base.points))
    || (authorized.zones !== undefined && authorized.zones !== JSON.stringify(base.zones.zones))) {
    throw new TrustError("overlay-unverified", "Overlay was not verified for this base");
  }
  const overlay = verified.document;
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
      const replacement = verified.replacementZones.zones.find((zone) => zone.id === operation.zoneId);
      if (!replacement) throw new TrustError("overlay-zone-missing", "Replacement zone is missing from the verified overlay");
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

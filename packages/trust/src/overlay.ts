/**
 * Signed overlay verification and merge. After merge, the 10 m official-point
 * border rule runs again so an overlay cannot add an official point deep inside
 * the hazard zone.
 */
import {
  classifyOfficialPoint, validHybridKeyIds,
} from "@evacup/core";
import type { SafePoint, ZoneSet } from "@evacup/core";
import { overlayPayload } from "./canonical.js";
import {
  findPublisher, findPublisherKey, keyIsInWindow, keyIsRevoked,
} from "./directory.js";
import { parseOverlay } from "./parse.js";
import { assertCapability, assertGeometryInScope } from "./scope.js";
import type {
  OverlayDocument, RevokedKeys, TrustDirectory, TrustVerifyOptions,
} from "./types.js";
import { isExpired, TrustError } from "./verify.js";

export async function verifyOverlay(
  value: unknown,
  input: {
    directory: TrustDirectory;
    revocations: RevokedKeys;
    baseSequence: number;
    minimumOverlaySequence?: number;
    zones?: ZoneSet;
    options?: TrustVerifyOptions;
  },
): Promise<OverlayDocument> {
  const overlay = parseOverlay(value);
  if (!overlay) throw new TrustError("overlay-invalid", "Overlay is invalid");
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

  const points = overlay.operations.flatMap((operation) =>
    operation.op === "upsert-point" ? [operation.point.coordinates as [number, number]] : []);
  assertGeometryInScope(publisher, { points, zones: input.zones });
  return overlay;
}

export function mergeOverlay(
  base: { points: readonly SafePoint[]; zones: ZoneSet },
  overlay: OverlayDocument,
  replacementZones?: ZoneSet,
): { points: SafePoint[]; zones: ZoneSet } {
  const points = new Map(base.points.map((point) => [point.id, point]));
  let zones = base.zones;
  for (const operation of overlay.operations) {
    if (operation.op === "retire-point") points.delete(operation.id);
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
      zones = {
        zones: [
          ...zones.zones.filter((zone) => zone.id !== operation.zoneId),
          ...replacementZones.zones.filter((zone) => zone.id === operation.zoneId),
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

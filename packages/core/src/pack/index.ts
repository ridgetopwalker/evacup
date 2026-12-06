import { AREA_NAMES_PATH, parseAreaNames } from "../area-names.js";
import type {
  PackDatasetSource, PackFile, PackFileError, PackLicenseMetadata, PackManifest, PackReader, PackReaderOptions,
  PackSignature, PackSignatureVerifier, PackSource, RoutingGraph, SafePoint, WaterwayCollection, ZoneSet,
} from "../types.js";
import {
  isAreaGeometry, isBounds, isDisclaimerSet, isFiniteNumber, isLineGeometry, isLngLat, isNonemptyString as nonempty,
  isPointMetadata, isRecord, isSafePointKind, isTimestamp, isZoneSemantics,
} from "../validation.js";

const digestPattern = /^[a-f0-9]{64}$/i;
const hazards = new Set(["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"]);
const edgeModes = new Set(["walk", "drive"]);
const edgeFlags = new Set(["bridge", "closed", "unpaved", "water"]);

function unique<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

function safePath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every((part) =>
    /^[a-zA-Z\d_](?:[a-zA-Z\d._@ -]*[a-zA-Z\d._@-])?$/.test(part));
}

function isPackFile(value: unknown): value is PackFile {
  return isRecord(value) && safePath(value.path) && value.path !== "manifest.json"
    && typeof value.sha256 === "string" && digestPattern.test(value.sha256)
    && isFiniteNumber(value.bytes) && Number.isSafeInteger(value.bytes) && value.bytes >= 0;
}

function isDataset(value: unknown): value is PackDatasetSource {
  return isRecord(value) && [value.id, value.dataset, value.version, value.license, value.attribution].every(nonempty);
}

function isSignature(value: unknown): value is PackSignature {
  return isRecord(value) && value.algorithm === "Ed25519" && nonempty(value.keyId)
    && typeof value.value === "string";
}

function validLicenseFields(value: Partial<PackLicenseMetadata>): boolean {
  const { assemblyLimitsKeys } = value;
  return [value.license, value.attribution, value.licenseUrl, value.offer, value.disclaimer,
    value.disclaimerKey, value.assemblyLimitsKey]
    .every((field) => field === undefined || nonempty(field))
    && (assemblyLimitsKeys === undefined || (Array.isArray(assemblyLimitsKeys) && assemblyLimitsKeys.length > 0
      && assemblyLimitsKeys.every(nonempty) && unique(assemblyLimitsKeys, (key) => key)))
    && (value.databaseType === undefined || value.databaseType === "Derivative Database");
}

function validInput(value: unknown): boolean {
  return value === undefined || (isRecord(value) && safePath(value.inputPath)
    && nonempty(value.pinnedUrl) && nonempty(value.archivePath)
    && typeof value.sha256 === "string" && digestPattern.test(value.sha256)
    && isFiniteNumber(value.bytes) && Number.isSafeInteger(value.bytes) && value.bytes >= 0
    && ((value.archiveSha256 === undefined && value.archiveBytes === undefined)
      || (typeof value.archiveSha256 === "string" && digestPattern.test(value.archiveSha256)
        && isFiniteNumber(value.archiveBytes) && Number.isSafeInteger(value.archiveBytes) && value.archiveBytes >= 0)));
}

function validLandcover(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "boolean";
}

function isManifest(value: unknown): value is PackManifest {
  if (!isRecord(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)
    || !nonempty(value.packId) || !nonempty(value.region) || !isTimestamp(value.builtAt) || !isSignature(value.signature)
    || !Array.isArray(value.sources) || !value.sources.every(isDataset) || !unique(value.sources, (source) => source.id)
    || !Array.isArray(value.files) || !value.files.every(isPackFile) || !unique(value.files, (file) => file.path)) {
    return false;
  }
  const { bounds, distribution, attribution } = value;
  if (value.schemaVersion === 1) {
    // Only v2 signatures cover the notice list.
    return value.sources.every((entry) => entry.assemblyLimitsKeys === undefined)
      && value.files.every((entry) => entry.assemblyLimitsKeys === undefined)
      && (!Array.isArray(attribution) || attribution.every((entry) => !isRecord(entry) || entry.assemblyLimitsKeys === undefined));
  }
  return value.sources.every((entry) => (entry.retrievedAt === undefined || isTimestamp(entry.retrievedAt))
      && (entry.disclaimerSet === undefined || isDisclaimerSet(entry.disclaimerSet))
      && (entry.attributionKey === undefined || nonempty(entry.attributionKey))
      && (entry.zoneSemantics === undefined || isZoneSemantics(entry.zoneSemantics))
      && (entry.zoneSemanticsKey === undefined || nonempty(entry.zoneSemanticsKey))
      && validLicenseFields(entry) && validInput(entry.input))
    && value.files.every((file) => (file.class === undefined || file.class === "S" || file.class === "H")
      && validLicenseFields(file) && (file.sourceId === undefined || nonempty(file.sourceId))
      && validLandcover(file.landcoverDetected))
    && (value.packVersion === undefined || nonempty(value.packVersion))
    && (value.license === undefined || nonempty(value.license))
    && (bounds === undefined || isBounds(bounds))
    && (distribution === undefined || distribution === "public" || distribution === "local-only")
    && (attribution === undefined || (Array.isArray(attribution) && attribution.every((entry) =>
      isRecord(entry) && [entry.id, entry.license, entry.attribution].every(nonempty)
      && Array.isArray(entry.files) && entry.files.every(nonempty) && validLicenseFields(entry)
      && (entry.upstream === undefined || nonempty(entry.upstream)) && validLandcover(entry.landcoverDetected))))
    && (value.safetyInventory === undefined || value.files.some((file) =>
      file.path === value.safetyInventory && file.class === "S"))
    && (value.areaNames === undefined || (value.areaNames === AREA_NAMES_PATH
      && value.files.some((file) => file.path === AREA_NAMES_PATH && file.class === "H")));
}

function isZones(value: unknown): value is ZoneSet {
  return isRecord(value) && Array.isArray(value.zones) && value.zones.every((zone) =>
    isRecord(zone) && nonempty(zone.id) && nonempty(zone.sourceId)
    && typeof zone.hazard === "string" && hazards.has(zone.hazard)
    && (zone.tsunamiSource === undefined || zone.tsunamiSource === "local" || zone.tsunamiSource === "distant")
    && (zone.outsideHazard === undefined || typeof zone.outsideHazard === "boolean")
    && (zone.zoneSemantics === undefined || isZoneSemantics(zone.zoneSemantics))
    && isAreaGeometry(zone.geometry)) && unique(value.zones, (zone) => zone.id);
}

function isWaterways(value: unknown): value is WaterwayCollection {
  return isRecord(value) && value.type === "FeatureCollection" && Array.isArray(value.features)
    && value.features.every((feature) => isRecord(feature) && feature.type === "Feature"
      && (feature.id === undefined || nonempty(feature.id) || Number.isSafeInteger(feature.id))
      && isLineGeometry(feature.geometry) && (feature.properties === null || isRecord(feature.properties)));
}

function parseSafePoints(value: unknown, schemaVersion: number): readonly SafePoint[] | null {
  const points = schemaVersion === 2 && isRecord(value) ? value.safePoints : value;
  return Array.isArray(points) && points.every((point) =>
    isRecord(point) && nonempty(point.id) && nonempty(point.sourceId) && isLngLat(point.coordinates)
    && isSafePointKind(point.kind) && isPointMetadata(point)
    && (point.name === undefined || typeof point.name === "string")
    && (point.nodeId === undefined || nonempty(point.nodeId))) && unique(points, (point) => point.id)
    ? points : null;
}

function isGraph(value: unknown): value is RoutingGraph {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false;
  if (!value.nodes.every((node) => isRecord(node) && nonempty(node.id)
    && isLngLat(node.coordinates) && isFiniteNumber(node.elevationM)) || !unique(value.nodes, (node) => node.id)) {
    return false;
  }
  const nodeIds = new Set(value.nodes.map((node) => node.id));
  return value.edges.every((edge) => isRecord(edge) && nonempty(edge.id)
    && nodeIds.has(edge.from) && nodeIds.has(edge.to) && isFiniteNumber(edge.lengthM) && edge.lengthM > 0
    && Array.isArray(edge.modes) && edge.modes.length > 0 && edge.modes.every((mode) => edgeModes.has(mode))
    && Array.isArray(edge.flags) && edge.flags.every((flag) => edgeFlags.has(flag))
    && (edge.name === undefined || typeof edge.name === "string")
    && (edge.ref === undefined || typeof edge.ref === "string")
    && (edge.coordinates === undefined || (Array.isArray(edge.coordinates)
      && edge.coordinates.length >= 2 && edge.coordinates.every(isLngLat))))
    && unique(value.edges, (edge) => edge.id);
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
}

function licensePayload({
  licenseUrl, offer, databaseType, disclaimer, disclaimerKey, assemblyLimitsKey, assemblyLimitsKeys,
}: Partial<PackLicenseMetadata>) {
  return { licenseUrl, offer, databaseType, disclaimer, disclaimerKey, assemblyLimitsKey, assemblyLimitsKeys };
}

/** Encodes the signed fields for the manifest's schema version in fixed field order. */
export function packSignaturePayload(manifest: PackManifest): Uint8Array {
  const { schemaVersion, packId, region, builtAt, sources, files, safetyInventory, areaNames,
    packVersion, bounds, distribution, license, attribution: credits, signature } = manifest;
  const v2 = schemaVersion === 2;
  return new TextEncoder().encode(JSON.stringify({
    schemaVersion, packId, region, builtAt,
    sources: sources.map((entry) => {
      const { id, dataset, version, license, attribution, retrievedAt, input,
        disclaimerSet, attributionKey, zoneSemantics, zoneSemanticsKey } = entry;
      return {
        id, dataset, version, license, attribution, retrievedAt: v2 ? retrievedAt : undefined,
        ...(v2 && { ...licensePayload(entry), disclaimerSet, attributionKey, zoneSemantics, zoneSemanticsKey }),
        input: v2 && input ? {
          inputPath: input.inputPath, pinnedUrl: input.pinnedUrl, archivePath: input.archivePath,
          sha256: input.sha256, bytes: input.bytes, archiveSha256: input.archiveSha256, archiveBytes: input.archiveBytes,
        } : undefined,
      };
    }),
    files: files.map((entry) => {
      const { path, sha256, bytes, class: fileClass, sourceId, license, attribution, landcoverDetected } = entry;
      return {
        path, sha256, bytes, class: v2 ? fileClass : undefined,
        ...(v2 && { sourceId, license, attribution, ...licensePayload(entry), landcoverDetected }),
      };
    }),
    safetyInventory: v2 ? safetyInventory : undefined,
    areaNames: v2 ? areaNames : undefined,
    ...(v2 && {
      packVersion, bounds, distribution, license,
      attribution: credits?.map((entry) => ({
        id: entry.id, files: entry.files, license: entry.license, attribution: entry.attribution,
        ...licensePayload(entry), upstream: entry.upstream, landcoverDetected: entry.landcoverDetected,
      })),
    }),
    signature: { algorithm: signature.algorithm, keyId: signature.keyId },
  }));
}

/** Creates a verifier whose trusted public keys are supplied independently of the pack. */
export function createEd25519Verifier(trustedKeys: ReadonlyMap<string, CryptoKey>): PackSignatureVerifier {
  const keys = new Map(trustedKeys);
  return async (payload, signature) => {
    const key = keys.get(signature.keyId);
    if (!key || signature.algorithm !== "Ed25519" || !/^[A-Za-z\d+/]{86}==$/.test(signature.value)) return false;
    try {
      const bytes = Uint8Array.from(atob(signature.value), (character) => character.charCodeAt(0));
      return await crypto.subtle.verify("Ed25519", key, bytes, Uint8Array.from(payload));
    } catch {
      return false;
    }
  };
}

async function verifyBytes(file: PackFile, bytes: Uint8Array): Promise<PackFileError["reason"] | null> {
  if (bytes.byteLength !== file.bytes) return "size-mismatch";
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex === file.sha256.toLowerCase() ? null : "hash-mismatch";
}

export class PackSignatureError extends Error {
  constructor(readonly reason: "unsigned" | "invalid") {
    super(reason === "unsigned" ? "Pack manifest is unsigned" : "Pack manifest signature is invalid");
    this.name = "PackSignatureError";
  }
}

export function createPackReader(
  source: PackSource, options: PackReaderOptions = {},
): PackReader & Required<Pick<PackReader, "loadFloodPack" | "loadAreaNames">> {
  const { minimumBuiltAt: minimum, verifySignature: verifier, allowUnsigned, rollbackStore } = options;
  if (minimum !== undefined && !isTimestamp(minimum)) throw new Error("Invalid minimum pack build timestamp");
  async function tooOld(manifest: PackManifest): Promise<boolean> {
    if (minimum !== undefined && Date.parse(manifest.builtAt) < Date.parse(minimum)) return true;
    const persisted = await rollbackStore?.getMinimumBuiltAt(manifest.packId);
    if (persisted === undefined) return false;
    if (!isTimestamp(persisted)) throw new Error("Invalid persisted pack build timestamp");
    return Date.parse(manifest.builtAt) < Date.parse(persisted);
  }
  let manifestRead: Promise<PackManifest> | undefined;

  async function checkSignature(manifest: PackManifest): Promise<boolean> {
    if (!verifier || !manifest.signature.value) return false;
    try {
      return (await verifier.call(options, packSignaturePayload(manifest), { ...manifest.signature })) === true;
    } catch {
      return false;
    }
  }

  function readManifest(): Promise<PackManifest> {
    manifestRead ??= source.getBytes("manifest.json").then(async (bytes) => {
      const manifest = parseJson(bytes);
      if (!isManifest(manifest)) throw new Error("Invalid or unsupported pack manifest");
      if (await tooOld(manifest)) throw new Error("Pack build predates the trusted minimum");
      if (verifier) {
        if (!manifest.signature.value) {
          if (allowUnsigned !== true) throw new PackSignatureError("unsigned");
        } else {
          if (!(await checkSignature(manifest))) throw new PackSignatureError("invalid");
          if (rollbackStore) {
            const verified = await verifyFiles(manifest);
            if (!verified.ok) {
              const { path, reason } = verified.errors[0];
              throw new Error("Pack file " + path + " failed verification (" + reason + ")");
            }
            if (!await rollbackStore.acceptBuiltAt(manifest.packId, manifest.builtAt)) {
              throw new Error("Pack build predates the trusted minimum");
            }
          }
        }
      }
      return manifest;
    }).catch((error: unknown) => {
      if (!(error instanceof PackSignatureError)) manifestRead = undefined;
      throw error;
    });
    return manifestRead;
  }

  async function loadFile<T>(
    path: string,
    parse: (value: unknown, schemaVersion: number) => T | null,
  ): Promise<{ value: T; sourceIds: Set<string> }> {
    const manifest = await readManifest();
    const file = manifest.files.find((entry) => entry.path === path);
    if (!file) throw new Error("Missing pack entry " + path);
    // Snapshot the source bytes so verification and parsing use the same content.
    const bytes = Uint8Array.from(await source.getBytes(path));
    const reason = await verifyBytes(file, bytes);
    if (reason) throw new Error("Pack file " + path + " failed verification (" + reason + ")");
    const value = parse(parseJson(bytes), manifest.schemaVersion);
    if (value === null) throw new Error("Invalid pack file " + path);
    return { value, sourceIds: new Set(manifest.sources.map(({ id }) => id)) };
  }

  async function verifyFiles(manifest: PackManifest) {
    const errors: PackFileError[] = [];
    for (const file of manifest.files) {
      const { path } = file;
      try {
        if (!isPackFile(file)) throw new Error("Invalid pack entry");
        const reason = await verifyBytes(file, await source.getBytes(path));
        if (reason) errors.push({ path, reason });
      } catch {
        errors.push({ path, reason: "unreadable" });
      }
    }
    return errors.length ? { ok: false as const, errors } : { ok: true as const };
  }

  async function loadZones(path: string, floodOnly = false): Promise<ZoneSet> {
    const { value, sourceIds } = await loadFile(path, (data) => isZones(data)
      && (!floodOnly || data.zones.every(({ hazard }) => hazard === "flood")) ? data : null);
    if (value.zones.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown zone source");
    return value;
  }

  async function loadGraph(): Promise<RoutingGraph> {
    return (await loadFile("graph.json", (data) => isGraph(data) ? data : null)).value;
  }

  return {
    async readManifest() {
      return structuredClone(await readManifest());
    },
    async verifySignature(manifest) {
      return isManifest(manifest) && !await tooOld(manifest) && checkSignature(manifest);
    },
    verifyFiles,
    loadZones: () => loadZones("zones.json"),
    async loadSafePoints() {
      const { value, sourceIds } = await loadFile("safe-points.json", parseSafePoints);
      if (value.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown safe point source");
      return value;
    },
    loadGraph,
    async loadAreaNames() {
      const { schemaVersion, areaNames } = await readManifest();
      if (schemaVersion !== 2 || areaNames === undefined) return undefined;
      try {
        return (await loadFile(areaNames, parseAreaNames)).value;
      } catch (error) {
        // A missing optional payload has no label data. Whole-pack verification
        // still flags a declared file that is unavailable.
        if (isRecord(error) && (error.code === "ENOENT" || error.status === 404)) return undefined;
        throw error;
      }
    },
    async loadFloodPack() {
      const { bounds, files } = await readManifest();
      const listed = (path: string) => files.some((file) => file.path === path);
      const [general, flood, graph, waterways] = await Promise.all([
        loadZones("zones.json"),
        listed("flood-zones.json") ? loadZones("flood-zones.json", true) : undefined,
        loadGraph(),
        listed("waterways.geojson")
          ? loadFile("waterways.geojson", (data) => isWaterways(data) ? data : null).then(({ value }) => value)
          : undefined,
      ]);
      const generalFloodZones = general.zones.filter(({ hazard }) => hazard === "flood");
      return { bounds, graph, waterways, zones: flood || generalFloodZones.length
        ? { zones: [...generalFloodZones, ...(flood?.zones ?? [])] } : undefined };
    },
  };
}

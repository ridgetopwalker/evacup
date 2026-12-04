import type {
  CreatePackReader, PackDatasetSource, PackFile, PackFileError, PackManifest, PackSignature,
  PackSignatureVerifier, RoutingGraph, SafePoint, ZoneSet,
} from "../types.js";
import { isAreaGeometry, isFiniteNumber, isLngLat, isRecord, isTimestamp } from "../validation.js";

const digestPattern = /^[a-f0-9]{64}$/i;
const hazards = new Set(["tsunami", "earthquake", "tornado", "flood", "hurricane", "volcano"]);
const safePointKinds = new Set(["assembly-area", "route-high-end", "ves", "computed-boundary-node"]);
const edgeModes = new Set(["walk", "drive"]);
const edgeFlags = new Set(["bridge", "closed", "unpaved", "water"]);

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function unique<T>(items: readonly T[], key: (item: T) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

function safePath(path: unknown): path is string {
  return typeof path === "string" && path.split("/").every((part) =>
    /^[a-zA-Z\d_][a-zA-Z\d._-]*$/.test(part));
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

function isManifest(value: unknown): value is PackManifest {
  if (!isRecord(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2)
    || !nonempty(value.packId) || !nonempty(value.region) || !isTimestamp(value.builtAt) || !isSignature(value.signature)
    || !Array.isArray(value.sources) || !value.sources.every(isDataset) || !unique(value.sources, (source) => source.id)
    || !Array.isArray(value.files) || !value.files.every(isPackFile) || !unique(value.files, (file) => file.path)) {
    return false;
  }
  if (value.schemaVersion === 1) return true;
  return value.sources.every(({ retrievedAt }) => retrievedAt === undefined || isTimestamp(retrievedAt))
    && value.files.every((file) => file.class === undefined || file.class === "S" || file.class === "H")
    && (value.safetyInventory === undefined || value.files.some((file) =>
      file.path === value.safetyInventory && file.class === "S"));
}

function isZones(value: unknown): value is ZoneSet {
  return isRecord(value) && Array.isArray(value.zones) && value.zones.every((zone) =>
    isRecord(zone) && nonempty(zone.id) && nonempty(zone.sourceId)
    && typeof zone.hazard === "string" && hazards.has(zone.hazard)
    && (zone.tsunamiSource === undefined || zone.tsunamiSource === "local" || zone.tsunamiSource === "distant")
    && isAreaGeometry(zone.geometry)) && unique(value.zones, (zone) => zone.id);
}

function isSafePoints(value: unknown): value is readonly SafePoint[] {
  return Array.isArray(value) && value.every((point) =>
    isRecord(point) && nonempty(point.id) && nonempty(point.sourceId) && isLngLat(point.coordinates)
    && typeof point.kind === "string" && safePointKinds.has(point.kind)
    && (point.name === undefined || typeof point.name === "string")
    && (point.nodeId === undefined || nonempty(point.nodeId))) && unique(value, (point) => point.id);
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
    && (edge.coordinates === undefined || (Array.isArray(edge.coordinates)
      && edge.coordinates.length >= 2 && edge.coordinates.every(isLngLat))))
    && unique(value.edges, (edge) => edge.id);
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
}

/** Encodes the signed fields for the manifest's schema version in fixed field order. */
export function packSignaturePayload(manifest: PackManifest): Uint8Array {
  const { schemaVersion, packId, region, builtAt, sources, files, safetyInventory, signature } = manifest;
  const v2 = schemaVersion === 2;
  return new TextEncoder().encode(JSON.stringify({
    schemaVersion, packId, region, builtAt,
    sources: sources.map(({ id, dataset, version, license, attribution, retrievedAt }) => ({
      id, dataset, version, license, attribution, retrievedAt: v2 ? retrievedAt : undefined,
    })),
    files: files.map(({ path, sha256, bytes, class: fileClass }) => ({
      path, sha256, bytes, class: v2 ? fileClass : undefined,
    })),
    safetyInventory: v2 ? safetyInventory : undefined,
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

export const createPackReader: CreatePackReader = (source, options = {}) => {
  const { minimumBuiltAt: minimum, verifySignature: verifier, allowUnsigned } = options;
  if (minimum !== undefined && !isTimestamp(minimum)) throw new Error("Invalid minimum pack build timestamp");
  const tooOld = (manifest: PackManifest) => minimum !== undefined
    && Date.parse(manifest.builtAt) < Date.parse(minimum);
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
    manifestRead ??= source.getBytes("manifest.json").then((bytes) => {
      const manifest = parseJson(bytes);
      if (!isManifest(manifest)) throw new Error("Invalid or unsupported pack manifest");
      if (tooOld(manifest)) throw new Error("Pack build predates the trusted minimum");
      return manifest;
    }).catch((error: unknown) => {
      manifestRead = undefined;
      throw error;
    }).then(async (manifest) => {
      // Cache this authentication decision, including rejection, for the reader's lifetime.
      if (!verifier) return manifest;
      if (!manifest.signature.value) {
        if (allowUnsigned !== true) throw new PackSignatureError("unsigned");
      } else if (!(await checkSignature(manifest))) {
        throw new PackSignatureError("invalid");
      }
      return manifest;
    });
    return manifestRead;
  }

  async function loadFile<T>(
    path: string,
    validate: (value: unknown) => value is T,
  ): Promise<{ value: T; sourceIds: Set<string> }> {
    const manifest = await readManifest();
    const file = manifest.files.find((entry) => entry.path === path);
    if (!file) throw new Error("Missing pack entry " + path);
    // Snapshot the source bytes so verification and parsing use the same content.
    const bytes = Uint8Array.from(await source.getBytes(path));
    const reason = await verifyBytes(file, bytes);
    if (reason) throw new Error("Pack file " + path + " failed verification (" + reason + ")");
    const value = parseJson(bytes);
    if (!validate(value)) throw new Error("Invalid pack file " + path);
    return { value, sourceIds: new Set(manifest.sources.map(({ id }) => id)) };
  }

  return {
    async readManifest() {
      return structuredClone(await readManifest());
    },
    async verifySignature(manifest) {
      return isManifest(manifest) && !tooOld(manifest) && checkSignature(manifest);
    },
    async verifyFiles(manifest) {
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
      return errors.length ? { ok: false, errors } : { ok: true };
    },
    async loadZones() {
      const { value, sourceIds } = await loadFile("zones.json", isZones);
      if (value.zones.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown zone source");
      return value;
    },
    async loadSafePoints() {
      const { value, sourceIds } = await loadFile("safe-points.json", isSafePoints);
      if (value.some(({ sourceId }) => !sourceIds.has(sourceId))) throw new Error("Unknown safe point source");
      return value;
    },
    async loadGraph() {
      return (await loadFile("graph.json", isGraph)).value;
    },
  };
};

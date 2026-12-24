import type { PackMultiSignature, TrustedHybridKey } from "@evacup/core";

export const SPEC_VERSION = 1;

export type TrustSignature = PackMultiSignature;

export interface StewardIdentity {
  readonly name: string;
  readonly contact: string;
}

export interface RoleThreshold {
  readonly keyIds: readonly string[];
  readonly threshold: number;
}

export interface RootRoles {
  readonly root: RoleThreshold;
  readonly directory: RoleThreshold;
  readonly snapshot: RoleThreshold;
  readonly timestamp: RoleThreshold;
}

export interface RootMetadata {
  readonly _type: "evacup-root";
  readonly specVersion: 1;
  readonly version: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly steward: StewardIdentity;
  readonly roles: RootRoles;
  readonly keys: Readonly<Record<string, { readonly keys: TrustedHybridKey["keys"] }>>;
  readonly policy: {
    readonly minClientSignaturePolicy: string;
    readonly hybridRequiredAfter: string | null;
  };
  readonly signatures: readonly TrustSignature[];
}

export type PublisherScope =
  | { readonly type: "bbox"; readonly bounds: readonly [number, number, number, number] }
  | { readonly type: "fips"; readonly codes: readonly string[] };

export type PublisherCapability = "pack" | "overlay:points" | "overlay:zones";

export interface PublisherKeyRecord {
  readonly keyId: string;
  readonly keys: TrustedHybridKey["keys"];
  readonly notBefore: string;
  readonly notAfter: string;
  readonly delegatedBy?: string;
}

export interface PublisherRecord {
  readonly publisherId: string;
  readonly displayName: string;
  readonly kind: string;
  readonly domains: readonly string[];
  readonly status: "active" | "suspended" | "retired";
  readonly keys: readonly PublisherKeyRecord[];
  readonly scopes: readonly PublisherScope[];
  readonly capabilities: readonly PublisherCapability[];
  readonly witnessRequired: boolean;
}

export interface WitnessRecord {
  readonly witnessId: string;
  readonly displayName: string;
  readonly keys: readonly PublisherKeyRecord[];
}

export interface TrustDirectory {
  readonly _type: "evacup-trust-directory";
  readonly specVersion: 1;
  readonly version: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly publishers: readonly PublisherRecord[];
  readonly witnesses: readonly WitnessRecord[];
  readonly mirrors: readonly { readonly url: string; readonly operator: string }[];
  readonly signatures: readonly TrustSignature[];
}

export interface RevocationEntry {
  readonly keyId: string;
  readonly revokedAt: string;
  readonly reason: string;
  readonly invalidatesSignedAfter?: string;
}

export interface RevokedKeys {
  readonly _type: "evacup-revocations";
  readonly specVersion: 1;
  readonly version: number;
  readonly publishedAt: string;
  readonly revoked: readonly RevocationEntry[];
  readonly signatures: readonly TrustSignature[];
}

export interface CatalogFileRef {
  readonly sha256: string;
  readonly bytes: number;
}

export interface CatalogArea {
  readonly areaId: string;
  readonly packId: string;
  readonly publisherId: string;
  readonly sequence: number;
  readonly manifest: CatalogFileRef;
  readonly overlays: readonly {
    readonly overlayId: string;
    readonly sequence: number;
    readonly sha256: string;
    readonly bytes: number;
  }[];
}

export interface CatalogSnapshot {
  readonly _type: "evacup-catalog";
  readonly specVersion: 1;
  readonly version: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly directory: CatalogFileRef & { readonly version: number };
  readonly revocations: CatalogFileRef & { readonly version: number };
  readonly areasIndex?: CatalogFileRef;
  readonly areas: readonly CatalogArea[];
  readonly mirrors: CatalogFileRef;
  readonly signatures: readonly TrustSignature[];
}

export interface MirrorHealthEntry {
  readonly url: string;
  readonly status: "healthy" | "quarantined";
  readonly reason?: string;
  readonly latencyMs?: number;
  readonly catalogVersion?: number;
  readonly checkedAt: string;
}

export interface MirrorsReport {
  readonly _type: "evacup-mirrors";
  readonly specVersion: 1;
  readonly version: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly newestCatalogVersion?: number;
  readonly mirrors: readonly MirrorHealthEntry[];
  readonly signatures: readonly TrustSignature[];
}

export type OverlayOperation =
  | {
    readonly op: "upsert-point";
    readonly point: {
      readonly id: string;
      readonly name?: string;
      readonly coordinates: readonly [number, number];
      readonly kind: string;
      readonly sourceId?: string;
    };
  }
  | { readonly op: "retire-point"; readonly id: string }
  | {
    readonly op: "replace-zone";
    readonly zoneId: string;
    readonly file: { readonly path: string; readonly bytes: number; readonly sha256: string };
  };

export interface OverlayDocument {
  readonly _type: "evacup-overlay";
  readonly specVersion: 1;
  readonly overlayId: string;
  readonly packId: string;
  readonly baseSequenceMin: number;
  readonly publisherId: string;
  readonly sequence: number;
  readonly publishedAt: string;
  readonly expires: string;
  readonly operations: readonly OverlayOperation[];
  readonly signatures: readonly TrustSignature[];
}

export interface TrustVerifyOptions {
  readonly now?: string;
  readonly mlDsaVerify?: import("@evacup/core").MlDsa65Verifier;
}

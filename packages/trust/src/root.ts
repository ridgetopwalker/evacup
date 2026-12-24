/**
 * Root rotation chain. Version n+1 must be signed by the threshold of root n
 * AND the threshold of root n+1, and the version must be exactly n+1. Skipping
 * a version is rejected so a stolen later root cannot jump the chain.
 */
import { rootPayload } from "./canonical.js";
import { parseRoot, trustedKeysFromRoot } from "./parse.js";
import type { RootMetadata, TrustVerifyOptions } from "./types.js";
import { assertThreshold, isExpired, TrustError } from "./verify.js";

export async function verifyRoot(
  value: unknown, options: TrustVerifyOptions = {},
): Promise<RootMetadata> {
  const root = parseRoot(value);
  if (!root) throw new TrustError("root-invalid", "Root metadata is invalid");
  const now = options.now ?? new Date().toISOString();
  if (isExpired(root.expires, now)) throw new TrustError("root-expired", "Root metadata is expired");
  await assertThreshold(rootPayload(root), root.signatures, trustedKeysFromRoot(root), root.roles.root, options);
  return root;
}

export async function verifyRootRotation(
  current: RootMetadata, nextValue: unknown, options: TrustVerifyOptions = {},
): Promise<RootMetadata> {
  const next = parseRoot(nextValue);
  if (!next) throw new TrustError("root-invalid", "Next root metadata is invalid");
  if (next.version !== current.version + 1) {
    throw new TrustError("root-skip", "Root version must be exactly current+1");
  }
  const now = options.now ?? new Date().toISOString();
  if (isExpired(next.expires, now)) throw new TrustError("root-expired", "Next root metadata is expired");
  const payload = rootPayload(next);
  // Old threshold authorizes the change; new threshold proves the new keys work.
  await assertThreshold(payload, next.signatures, trustedKeysFromRoot(current), current.roles.root, options);
  await assertThreshold(payload, next.signatures, trustedKeysFromRoot(next), next.roles.root, options);
  return next;
}

export async function walkRootChain(
  start: unknown, successive: readonly unknown[], options: TrustVerifyOptions = {},
): Promise<RootMetadata> {
  let current = await verifyRoot(start, options);
  for (const next of successive) current = await verifyRootRotation(current, next, options);
  return current;
}

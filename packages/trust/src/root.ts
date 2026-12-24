/**
 * Root rotation chain. Version n+1 must be signed by the threshold of root n
 * AND the threshold of root n+1, and the version must be exactly n+1. Skipping
 * a version is rejected so a stolen later root cannot jump the chain.
 */
import { rootPayload } from "./canonical.js";
import { parseRoot, trustedKeysFromRoot } from "./parse.js";
import type { RootMetadata, TrustVerifyOptions } from "./types.js";
import { assertKeyMeetsPolicy, assertThreshold, isExpired, TrustError } from "./verify.js";

export async function verifyRoot(
  value: unknown, options: TrustVerifyOptions & { allowExpired?: boolean } = {},
): Promise<RootMetadata> {
  const root = parseRoot(value);
  if (!root) throw new TrustError("root-invalid", "Root metadata is invalid");
  const now = options.now ?? new Date().toISOString();
  // A historical anchor may be expired once a later root has replaced it. The
  // signature still has to verify; only the current root's expiry is enforced.
  if (!options.allowExpired && isExpired(root.expires, now)) {
    throw new TrustError("root-expired", "Root metadata is expired");
  }
  await assertThreshold(rootPayload(root), root.signatures, trustedKeysFromRoot(root), root.roles.root, options);
  for (const record of Object.values(root.keys)) assertKeyMeetsPolicy(record.keys, root.policy, now);
  return root;
}

export async function verifyRootRotation(
  current: RootMetadata, nextValue: unknown, options: TrustVerifyOptions & { allowExpired?: boolean } = {},
): Promise<RootMetadata> {
  const next = parseRoot(nextValue);
  if (!next) throw new TrustError("root-invalid", "Next root metadata is invalid");
  if (next.version !== current.version + 1) {
    throw new TrustError("root-skip", "Root version must be exactly current+1");
  }
  const now = options.now ?? new Date().toISOString();
  // Intermediate roots may expire after a valid successor exists. Only the
  // current root's expiry is enforced by walkRootChain.
  if (!options.allowExpired && isExpired(next.expires, now)) {
    throw new TrustError("root-expired", "Next root metadata is expired");
  }
  const payload = rootPayload(next);
  // Old threshold authorizes the change; new threshold proves the new keys work.
  await assertThreshold(payload, next.signatures, trustedKeysFromRoot(current), current.roles.root, options);
  await assertThreshold(payload, next.signatures, trustedKeysFromRoot(next), next.roles.root, options);
  for (const record of Object.values(next.keys)) assertKeyMeetsPolicy(record.keys, next.policy, now);
  return next;
}

export async function walkRootChain(
  start: unknown, successive: readonly unknown[], options: TrustVerifyOptions = {},
): Promise<RootMetadata> {
  // Root 1 is the pinned trust anchor. Its expiry does not block a valid successor.
  let current = await verifyRoot(start, { ...options, allowExpired: successive.length > 0 });
  for (let index = 0; index < successive.length; index++) {
    const last = index === successive.length - 1;
    current = await verifyRootRotation(current, successive[index], { ...options, allowExpired: !last });
  }
  const now = options.now ?? new Date().toISOString();
  if (isExpired(current.expires, now)) throw new TrustError("root-expired", "Current root metadata is expired");
  return current;
}

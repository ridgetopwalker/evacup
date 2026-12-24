import { sha256Hex, walkRootChain } from "@evacup/trust";
import { FetchError, fetchHttpsBytes, joinUrl } from "./fetch.js";

/** Completion requires a 404 for the next version, including at the resource bound. */
export async function discoverRoots(
  upstream: string, rootPin: string, fetchImpl: typeof fetch = fetch,
  now = new Date().toISOString(), allowInsecureLoopback = false,
) {
  const get = async (n: number) => (await fetchHttpsBytes(
    joinUrl(upstream, "root/" + n + ".json"), fetchImpl, { allowInsecureLoopback },
  )).bytes;
  const first = await get(1);
  if (await sha256Hex(first) !== rootPin.replace(/^sha256:/, "").toLowerCase()) {
    throw new Error("Root pin does not match upstream root/1.json");
  }
  const rootBytes = [first];
  const maxRoots = 99;
  for (let version = 2; version <= maxRoots + 1; version++) {
    try {
      const bytes = await get(version);
      if (version > maxRoots) throw new Error("Root chain exceeds the discovery limit of " + maxRoots);
      rootBytes.push(bytes);
    } catch (error) {
      if (error instanceof FetchError && error.status === 404) break;
      throw error;
    }
  }
  const roots = rootBytes.map((bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const root = await walkRootChain(roots[0], roots.slice(1), { now });
  return { root, rootBytes };
}

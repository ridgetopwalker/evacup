/**
 * HTTPS fetch that refuses cross-host redirects. A mirror must not bounce the
 * client to another host, because that would hide which operator served bytes.
 */
export async function fetchHttpsBytes(
  url: string, fetchImpl: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; latencyMs: number; finalUrl: string }> {
  const started = Date.now();
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("Mirror fetch requires HTTPS");
  }
  const response = await fetchImpl(url, { redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (!location) throw new Error("Redirect without Location");
    const next = new URL(location, url);
    if (next.host !== parsed.host) throw new Error("Cross-host redirect refused");
    return fetchHttpsBytes(next.href, fetchImpl);
  }
  if (!response.ok) throw new Error("HTTP " + response.status + " fetching " + url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, latencyMs: Date.now() - started, finalUrl: response.url || url };
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

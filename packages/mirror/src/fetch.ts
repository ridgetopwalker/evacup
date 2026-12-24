/**
 * HTTPS fetch that refuses cross-host redirects. A mirror must not bounce the
 * client to another host, because that would hide which operator served bytes.
 * Loopback HTTP is allowed only when the caller opts in for local tests.
 */
const MAX_REDIRECTS = 5;

export interface FetchOptions {
  readonly allowInsecureLoopback?: boolean;
}

function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

export class FetchError extends Error {
  constructor(readonly status: number | undefined, message: string) {
    super(message);
    this.name = "FetchError";
  }
}

export async function fetchHttpsBytes(
  url: string, fetchImpl: typeof fetch = fetch, options: FetchOptions = {}, redirects = 0,
): Promise<{ bytes: Uint8Array; latencyMs: number; finalUrl: string }> {
  const started = Date.now();
  const parsed = new URL(url);
  const loopbackHttp = options.allowInsecureLoopback === true && parsed.protocol === "http:" && isLoopback(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopbackHttp) {
    throw new FetchError(undefined, "Mirror fetch requires HTTPS");
  }
  const response = await fetchImpl(url, { redirect: "manual" });
  if (response.status >= 300 && response.status < 400) {
    if (redirects >= MAX_REDIRECTS) throw new FetchError(response.status, "Too many redirects");
    const location = response.headers.get("location");
    if (!location) throw new FetchError(response.status, "Redirect without Location");
    const next = new URL(location, url);
    if (next.host !== parsed.host) throw new FetchError(response.status, "Cross-host redirect refused");
    if (next.protocol !== "https:" && !(options.allowInsecureLoopback && next.protocol === "http:" && isLoopback(next.hostname))) {
      throw new FetchError(response.status, "Redirect to a non-HTTPS URL refused");
    }
    return fetchHttpsBytes(next.href, fetchImpl, options, redirects + 1);
  }
  if (!response.ok) throw new FetchError(response.status, "HTTP " + response.status + " fetching " + url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, latencyMs: Date.now() - started, finalUrl: response.url || url };
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + "/" + path.replace(/^\/+/, "");
}

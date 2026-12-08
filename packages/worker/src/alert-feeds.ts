import { parseCapXml, parseNwsAlertCollection } from "@evacup/core";
import type { CapAlert } from "@evacup/core";

/**
 * Downloads and parses the official alert feeds:
 * - NWS: active alerts per state area from api.weather.gov (GeoJSON).
 * - NTWC: the National Tsunami Warning Center's latest CAP XML bulletin from tsunami.gov.
 * Requests are defensive: fixed timeout, byte limit enforced while streaming
 * (before parsing), no redirects, and a User-Agent with a contact address as
 * the NWS API asks of clients.
 */
export type AlertFeed = "nws" | "ntwc";
export type AlertFeedFetch = (url: string, init: RequestInit) => Promise<Response>;

// Byte limits per feed (2 MiB NWS, 1 MiB NTWC, from docs/ARCHITECTURE.md),
// sized well above normal feed sizes but small enough to bound Worker memory.
const feeds = {
  nws: {
    accept: "application/geo+json",
    maxBytes: 2 * 1024 * 1024,
  },
  ntwc: {
    accept: "application/cap+xml, application/xml",
    maxBytes: 1024 * 1024,
  },
} as const;
export const ntwcFeedUrl = "https://www.tsunami.gov/events/xml/PAAQCAP.xml";

export function nwsFeedUrl(area: string): string {
  return "https://api.weather.gov/alerts/active?area=" + encodeURIComponent(area);
}

const timeoutMs = 10_000;

/** Abandons a response stream so the connection is released; cancel errors are irrelevant here. */
function cancelBody(body: Pick<ReadableStream<Uint8Array>, "cancel"> | null): void {
  void body?.cancel().catch(() => {});
}

/**
 * Reads at most `maxBytes` into a preallocated buffer and decodes strict UTF-8.
 * The Content-Length header is checked first as a cheap reject, but the real
 * limit is enforced on the bytes actually received, since the header can be
 * missing or wrong.
 */
async function readBody(response: Response, maxBytes: number, signal?: AbortSignal): Promise<string> {
  if (!response.ok || !response.body || Number(response.headers.get("Content-Length")) > maxBytes) {
    cancelBody(response.body);
    throw new Error("Invalid feed response");
  }
  const reader = response.body.getReader();
  const onAbort = () => cancelBody(reader);
  signal?.addEventListener("abort", onAbort, { once: true });
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size));
      if (size + value.byteLength > maxBytes) throw new Error("Feed byte limit exceeded");
      bytes.set(value, size);
      size += value.byteLength;
    }
  } catch (error) {
    cancelBody(reader);
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

/**
 * Fetches one feed with a 10-second deadline covering both connection and body.
 * `redirect: "error"` keeps the Worker from being sent to a different host.
 * If the deadline fires after headers arrive, the late body is discarded.
 */
async function download(feed: AlertFeed, url: string, fetch: AlertFeedFetch): Promise<string> {
  const { accept, maxBytes } = feeds[feed];
  const controller = typeof AbortController === "undefined" ? undefined : new AbortController();
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error("Feed request timed out"));
      controller?.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      deadline,
      fetch(url, {
        headers: { "User-Agent": "EvacUp/0.1 (dev@ridgetopwalker.com)", Accept: accept },
        redirect: "error",
        signal: controller?.signal,
      }).then((response) => {
        if (expired) {
          cancelBody(response.body);
          throw new Error("Feed request timed out");
        }
        return readBody(response, maxBytes, controller?.signal);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches and parses one feed. Never throws. `complete` is true only when the
 * download succeeded and every message parsed; a partial result is still
 * returned so valid alerts are not lost, and `complete: false` lets the caller
 * mark the feed failed or stale.
 * Official text is preserved verbatim for display.
 */
export async function fetchAlerts(feed: AlertFeed, url: string, fetch: AlertFeedFetch): Promise<{
  readonly complete: boolean;
  readonly alerts: readonly CapAlert[];
}> {
  try {
    const text = await download(feed, url, fetch);
    const options = { preserveOfficialText: true };
    const results = feed === "nws"
      ? parseNwsAlertCollection(JSON.parse(text), options)
      : [parseCapXml(text, options)];
    return {
      complete: results.every((result) => result.ok),
      alerts: results.flatMap((result) => result.ok ? [result.alert] : []),
    };
  } catch {
    return { complete: false, alerts: [] };
  }
}

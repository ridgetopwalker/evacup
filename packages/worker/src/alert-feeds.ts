import { parseCapXml, parseNwsAlertCollection } from "@evacup/core";
import type { CapAlert } from "@evacup/core";

export type AlertFeed = "nws" | "ntwc";
export type AlertFeedFetch = (url: string, init: RequestInit) => Promise<Response>;

const feeds = {
  nws: {
    url: "https://api.weather.gov/alerts/active?area=OR",
    accept: "application/geo+json",
    maxBytes: 2 * 1024 * 1024,
  },
  ntwc: {
    url: "https://www.tsunami.gov/events/xml/PAAQCAP.xml",
    accept: "application/cap+xml, application/xml",
    maxBytes: 1024 * 1024,
  },
} as const;
const timeoutMs = 10_000;

function cancelBody(body: Pick<ReadableStream<Uint8Array>, "cancel"> | null): void {
  void body?.cancel().catch(() => {});
}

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

async function download(feed: AlertFeed, fetch: AlertFeedFetch): Promise<string> {
  const { url, accept, maxBytes } = feeds[feed];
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

export async function fetchAlerts(feed: AlertFeed, fetch: AlertFeedFetch): Promise<{
  readonly complete: boolean;
  readonly alerts: readonly CapAlert[];
}> {
  try {
    const text = await download(feed, fetch);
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

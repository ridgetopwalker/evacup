import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorker, lastHeardKey, snapshotKey } from "../src/index.js";
import { safeLog } from "../src/safe-log.js";
import { MemoryKv, MemoryR2 } from "./fakes.js";

const path = "/packs/seaside/v1/coast.pmtiles";
const now = Date.parse("2026-01-02T01:00:00Z");
function noData(lastHeardAt: string | null) {
  return {
    status: "no-data", lastHeardAt,
    guidance: { label: "EvacUp guidance:", status: "follow-officials", message: "Follow official instructions." },
  };
}

const snapshot = {
  status: "ok" as const,
  lastHeardAt: "2026-01-02T00:59:30Z",
  expiresAt: "2026-01-02T01:02:00Z",
  alerts: [{ id: "synthetic-alert" }],
};
const tick = { scheduledTime: now, cron: "* * * * *", noRetry() {} };

let kv: MemoryKv;
let r2: MemoryR2;
let worker: ReturnType<typeof createWorker>;

function request(route: string, options?: RequestInit): Promise<Response> {
  return worker.fetch(new Request("https://worker.example.invalid" + route, options), {
    ALERTS_KV: kv, PACKS_R2: r2,
  });
}

beforeEach(() => {
  kv = new MemoryKv();
  r2 = new MemoryR2();
  worker = createWorker(undefined, () => now);
  r2.store("seaside/v1/coast.pmtiles", "abcdefghij", "artifact-1", "application/vnd.pmtiles");
});

afterEach(() => vi.restoreAllMocks());

describe("health and alert snapshots", () => {
  it("serves health, rejects unsupported methods, and returns 404 for unknown paths", async () => {
    const health = await request("/api/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    const method = await request("/api/health", { method: "POST" });
    expect(method.status).toBe(405);
    expect(method.headers.get("Allow")).toBe("GET");
    expect((await request("/unmatched")).status).toBe(404);
  });

  it("returns explicit no data and a null time before the first poll", async () => {
    const response = await request("/api/alerts/snapshot");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(noData(null));
  });

  it("returns the stored fresh snapshot unchanged", async () => {
    await kv.put(snapshotKey, JSON.stringify(snapshot));
    expect(await (await request("/api/alerts/snapshot")).json()).toEqual(snapshot);
  });

  it.each(["2026-02-30T00:00:00Z", "2026-03-01T00:00Z", "2026-02-28T24:00:00Z"])
    ("rejects invalid snapshot timestamp %s in storage and polls", async (expiresAt) => {
      const invalid = { ...snapshot, lastHeardAt: "2026-02-28T23:58:00Z", expiresAt };
      const clock = () => Date.parse("2026-02-28T23:59:30Z");
      const env = { ALERTS_KV: kv, PACKS_R2: r2 };
      worker = createWorker({ fetchSnapshot: async () => invalid }, clock);
      await worker.scheduled(tick, env);
      expect(await kv.get(snapshotKey)).toBeNull();
      expect(await kv.get(lastHeardKey)).toBeNull();
      await kv.put(snapshotKey, JSON.stringify(invalid));
      expect(await (await request("/api/alerts/snapshot")).json()).toEqual(noData(null));
    });

  it("accepts a leap-day timestamp with seconds, a fraction, and a numeric offset", async () => {
    worker = createWorker(undefined, () => Date.parse("2028-02-29T01:00:00Z"));
    const leap = { ...snapshot, lastHeardAt: "2028-02-29T01:59:30.500+01:00", expiresAt: "2028-02-29T01:02:00Z" };
    await kv.put(snapshotKey, JSON.stringify(leap));
    expect(await (await request("/api/alerts/snapshot")).json()).toEqual(leap);
  });

  it("preserves the last-heard time for expired, empty or corrupt snapshots", async () => {
    const old = { ...snapshot, lastHeardAt: "2026-01-02T00:05:00Z", expiresAt: "2026-01-02T00:10:00Z" };
    await kv.put(snapshotKey, JSON.stringify(old));
    expect(await (await request("/api/alerts/snapshot")).json())
      .toEqual(noData(old.lastHeardAt));
    await kv.put(lastHeardKey, snapshot.lastHeardAt);
    for (const stored of ["broken JSON", JSON.stringify({ ...snapshot, alerts: [] })]) {
      await kv.put(snapshotKey, stored);
      expect(await (await request("/api/alerts/snapshot")).json())
        .toEqual(noData(snapshot.lastHeardAt));
    }
  });

  it("fails closed on a storage exception and logs only a fixed error category", async () => {
    vi.spyOn(kv, "get").mockRejectedValue(new Error("synthetic raw error that must stay private"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const response = await request("/api/alerts/snapshot?unused=synthetic-query");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual(noData(null));
    expect(log).toHaveBeenCalledWith('{"route":"snapshot","status":503,"error":"storage"}');
  });
});

describe("R2 pack ranges", () => {
  it("streams the full object with metadata and immutable caching for a versioned path", async () => {
    const response = await request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.pmtiles");
    expect(response.headers.get("Content-Length")).toBe("10");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Content-Range")).toBeNull();
    expect(response.headers.get("ETag")).toBe('"artifact-1"');
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(await response.text()).toBe("abcdefghij");
    expect(r2.requestedRanges).toEqual([]);
  });

  it.each([
    ["bytes=0-0", "a", "bytes 0-0/10", 0, 1],
    ["bytes=2-5", "cdef", "bytes 2-5/10", 2, 4],
    ["bytes=8-", "ij", "bytes 8-9/10", 8, 2],
    ["bytes=-3", "hij", "bytes 7-9/10", 7, 3],
    ["bytes=7-99999999999999999999", "hij", "bytes 7-9/10", 7, 3],
    ["Bytes=-99999999999999999999", "abcdefghij", "bytes 0-9/10", 0, 10],
  ])("serves %s with the exact interval and body", async (range, body, contentRange, offset, length) => {
    const response = await request(path, { headers: { Range: range } });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe(contentRange);
    expect(response.headers.get("Content-Length")).toBe(String(length));
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect(await response.text()).toBe(body);
    expect(r2.requestedRanges).toEqual([{ offset, length }]);
  });

  it.each(["bytes=10-", "bytes=7-2", "bytes=-0", "bytes=99999999999999999999-"])
    ("returns 416 and the complete length for %s", async (range) => {
      const response = await request(path, { headers: { Range: range } });
      expect(response.status).toBe(416);
      expect(response.headers.get("Content-Range")).toBe("bytes */10");
      expect(await response.text()).toBe("");
      expect(r2.requestedRanges).toEqual([]);
    });

  it("returns 416 for a range on a zero-length object", async () => {
    r2.store("empty.bin", "", "empty");
    const response = await request("/packs/empty.bin", { headers: { Range: "bytes=0-" } });
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */0");
  });

  it.each(["things=0-2", "bytes=0-2,4-7", "bytes=nope", "bytes=-"])
    ("ignores unsupported or malformed Range %s and serves the complete object", async (range) => {
      const response = await request(path, { headers: { Range: range } });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("abcdefghij");
    });

  it("uses strong ETag matching for If-Range and returns a full object for a stale validator", async () => {
    for (const [validator, status] of [['"artifact-1"', 206], ['"old"', 200], ['W/"artifact-1"', 200]] as const) {
      const response = await request(path, { headers: { Range: "bytes=0-1", "If-Range": validator } });
      expect(response.status).toBe(status);
      expect(await response.text()).toBe(status === 206 ? "ab" : "abcdefghij");
    }
  });

  it("resolves ranges against the new metadata if an object is replaced during the read", async () => {
    r2.beforeRangeRead = (key) => {
      r2.beforeRangeRead = undefined;
      r2.store(key, "ABCDEF", "artifact-2");
    };
    const response = await request(path, { headers: { Range: "bytes=-2" } });
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 4-5/6");
    expect(response.headers.get("ETag")).toBe('"artifact-2"');
    expect(await response.text()).toBe("EF");
    expect(r2.requestedRanges).toEqual([{ offset: 8, length: 2 }, { offset: 4, length: 2 }]);
  });

  it("fails with a retryable response if both conditional range reads race a replacement", async () => {
    let replacements = 0;
    r2.beforeRangeRead = (key) => r2.store(key, "ABCDEF", "replacement-" + ++replacements);
    const response = await request(path, { headers: { Range: "bytes=0-1" } });
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(replacements).toBe(2);
  });

  it("requires revalidation on unversioned objects and returns 404 for missing or invalid paths", async () => {
    r2.store("index.json", "{}", "index");
    expect((await request("/packs/index.json")).headers.get("Cache-Control")).toBe("no-cache");
    expect((await request("/packs/missing.pmtiles", { headers: { Range: "bytes=0-0" } })).status).toBe(404);
    expect((await request("/packs/seaside%2fv1/coast.pmtiles")).status).toBe(404);
    expect((await request("/packs/%ZZ")).status).toBe(404);
  });
});

describe("scheduled adapter and logging", () => {
  it("does not poll by default and accepts an injected feed adapter", async () => {
    const env = { ALERTS_KV: kv, PACKS_R2: r2 };
    await worker.scheduled(tick, env);
    expect(await kv.get(snapshotKey)).toBeNull();
    const fetchSnapshot = vi.fn(async () => snapshot);
    worker = createWorker({ fetchSnapshot }, () => now);
    await worker.scheduled(tick, env);
    expect(fetchSnapshot).toHaveBeenCalledOnce();
    expect(await kv.get(lastHeardKey)).toBe(snapshot.lastHeardAt);
    expect(await (await request("/api/alerts/snapshot")).json()).toEqual(snapshot);
  });

  it("keeps the stored snapshot when a poll fails or brings an older response", async () => {
    await kv.put(lastHeardKey, snapshot.lastHeardAt);
    await kv.put(snapshotKey, JSON.stringify(snapshot));
    const env = { ALERTS_KV: kv, PACKS_R2: r2 };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await createWorker({ fetchSnapshot: async () => { throw new Error("raw upstream info"); } }, () => now)
      .scheduled(tick, env);
    await createWorker({ fetchSnapshot: async () => ({
      ...snapshot, lastHeardAt: "2026-01-02T00:58:00Z", alerts: [],
    }) }, () => now).scheduled(tick, env);
    expect(JSON.parse((await kv.get(snapshotKey))!)).toEqual(snapshot);
    expect(log).toHaveBeenCalledWith('{"route":"scheduled","error":"poll"}');
  });

  it("allows only approved field names and values in logs", () => {
    const capture = vi.fn();
    const inbound = {
      route: "pack", status: 206, ip: "synthetic-ip", ua: "synthetic-agent",
      url: "https://worker.example.invalid/?query=sample", query: "sample",
    } as const;
    safeLog(inbound, capture);
    safeLog({ route: "health", status: NaN, error: "raw error" } as never, capture);
    safeLog({ route: "raw path" } as never, capture);
    expect(capture.mock.calls).toEqual([
      ['{"route":"pack","status":206}'], ['{"route":"health"}'],
    ]);
  });
});

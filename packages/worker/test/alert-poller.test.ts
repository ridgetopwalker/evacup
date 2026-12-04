import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import deployedWorker, { createWorker, snapshotKey } from "../src/index.js";
import type { AlertFeedFetch, AlertPollerOptions, WorkerBindings } from "../src/index.js";
import seaside from "@evacup/core/regions/seaside-or.json" with { type: "json" };
import type { AlertRegionConfig } from "../src/index.js";
import { MemoryKv, MemoryR2 } from "./fakes.js";

function fixture(name: string): string {
  return readFileSync(new URL("../../../fixtures/alerts/" + name, import.meta.url), "utf8");
}

const [warning, advisory, watch, update, cancel, exercise, test] = JSON.parse(fixture("nws-seaside.geojson")).features;
const seasideRegion: AlertRegionConfig = {
  ...seaside, bounds: [seaside.bounds[0], seaside.bounds[1], seaside.bounds[2], seaside.bounds[3]],
};
const harbor: AlertRegionConfig = JSON.parse(readFileSync(
  new URL("../../../fixtures/regions/synthetic-harbor-ca.json", import.meta.url), "utf8",
));
const ntwcWarning = fixture("ntwc-warning.xml");
const ntwcCancel = fixture("ntwc-cancel.xml");
const distantNtwc = ntwcWarning.replace("Washington coast; northern Oregon coast", "Synthetic offshore epicenter");
const start = Date.parse("2026-01-02T02:02:00Z");
const noRetry = vi.fn();
const snapshotPath = "/api/alerts/snapshot";
const followOfficials = {
  label: "EvacUp guidance:", status: "follow-officials", message: "Follow official instructions.",
};

function scheduledAt(scheduledTime: number) {
  return { scheduledTime, cron: "*/2 * * * *", noRetry };
}

function harness(options: Omit<AlertPollerOptions, "fetch"> = {}) {
  const kv = new MemoryKv();
  const r2 = new MemoryR2();
  const env: WorkerBindings = { ALERTS_KV: kv, PACKS_R2: r2, ALERT_REGIONS: "bundled" };
  let now = start;
  let features: unknown[] = [];
  let ntwc = distantNtwc;
  const respond: AlertFeedFetch = async (url) => url.includes("weather.gov")
    ? Response.json({ type: "FeatureCollection", features })
    : new Response(ntwc);
  const fetch = vi.fn(respond);
  const worker = createWorker(undefined, () => now, { fetch, ...options });
  const request = (path: string, init?: RequestInit) =>
    worker.fetch(new Request("https://local.example.invalid" + path, init), env);

  return {
    fetch, kv, r2, env, worker, request, respond,
    setNws(...next: unknown[]) { features = next; },
    setNtwc(next: string) { ntwc = next; },
    setTime(minutes: number) { now = start + minutes * 60_000; },
    poll() { return worker.scheduled(scheduledAt(now), env); },
    async snapshot() { return (await request(snapshotPath)).json(); },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  noRetry.mockClear();
});

describe("T5 scheduled polling and snapshot", () => {
  it("polls both providers for the configured region through the default scheduled entry point", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    const h = harness();
    h.setNws(warning);
    h.setNtwc(ntwcWarning);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(h.respond as typeof globalThis.fetch);
    await deployedWorker.scheduled(scheduledAt(start), h.env);
    expect(fetch.mock.calls).toEqual([
      ["https://api.weather.gov/alerts/active?area=OR", expect.objectContaining({
        headers: {
          "User-Agent": "EvacUp/0.1 (dev@ridgetopwalker.com)", Accept: "application/geo+json",
        },
        signal: expect.any(AbortSignal),
      })],
      ["https://www.tsunami.gov/events/xml/PAAQCAP.xml", expect.objectContaining({
        headers: expect.objectContaining({ Accept: "application/cap+xml, application/xml" }),
      })],
    ]);
    expect(noRetry).toHaveBeenCalledOnce();
    expect((await h.snapshot()).alerts).toHaveLength(2);
  });

  it("serves each regional config with its own bbox, UGC matches and coastal segments", async () => {
    const h = harness();
    const env = {
      ...h.env, ALERT_REGIONS: JSON.stringify([seasideRegion, harbor]), DEFAULT_ALERT_REGION: seasideRegion.packId,
    };
    const polygon = {
      ...warning,
      geometry: { type: "Polygon", coordinates: [[
        [-123.17, 40.95], [-123.06, 40.95], [-123.06, 41.04], [-123.17, 41.04], [-123.17, 40.95],
      ]] },
      properties: { ...warning.properties, id: "synthetic-ca-polygon", geocode: { UGC: ["ORZ101"] } },
    };
    const zone = { ...advisory, properties: {
      ...advisory.properties, id: "synthetic-ca-ugc", areaDesc: "Fictional area", affectedZones: [], geocode: { UGC: ["CAZ101"] },
    } };
    h.fetch.mockImplementation(async (url) => {
      if (url.includes("area=CA")) return Response.json({
        type: "FeatureCollection", features: [polygon, zone, warning, advisory],
      });
      if (url.includes("area=OR")) return Response.json({ type: "FeatureCollection", features: [warning, polygon, zone] });
      return new Response(ntwcWarning.replace("Washington coast; northern Oregon coast", "Beacon Harbor coastal segment"));
    });
    const put = vi.spyOn(h.kv, "put");
    await h.worker.scheduled(scheduledAt(start), env);
    const read = async (suffix = "") => (await h.worker.fetch(
      new Request("https://local.example.invalid" + snapshotPath + suffix), env,
    )).json();
    expect((await read()).alerts.map(({ id }) => id)).toEqual(["synthetic-nws-warning"]);
    expect((await read("/" + harbor.packId + "?region=" + seasideRegion.packId)).alerts.map(({ id }) => id).sort())
      .toEqual(["synthetic-ca-polygon", "synthetic-ca-ugc", "synthetic-ntwc-warning"]);
    expect(h.fetch.mock.calls.map(([url]) => url).sort()).toEqual([
      "https://api.weather.gov/alerts/active?area=CA",
      "https://api.weather.gov/alerts/active?area=OR",
      "https://www.tsunami.gov/events/xml/PAAQCAP.xml",
    ]);
    expect(put).toHaveBeenCalledOnce();
    expect(await read("/unknown")).toMatchObject({ status: "no-data", guidance: followOfficials });
  });

  it("fails closed for missing, invalid, duplicate or changed region config with a populated cache", async () => {
    const h = harness();
    h.setNws(warning);
    await h.poll();
    expect((await h.snapshot()).status).toBe("ok");
    const get = vi.spyOn(h.kv, "get");
    const calls = h.fetch.mock.calls.length;
    for (const binding of [undefined, "{", [seasideRegion, seasideRegion], [{ ...seasideRegion, alertZones: [] }]]) {
      const env = { ...h.env, ALERT_REGIONS: binding };
      const response = await h.worker.fetch(new Request("https://local.example.invalid" + snapshotPath), env);
      expect(await response.json()).toMatchObject({ status: "no-data", lastHeardAt: null, guidance: followOfficials });
      await h.worker.scheduled(scheduledAt(start + 120_000), env);
    }
    expect(get).not.toHaveBeenCalled();
    expect(h.fetch).toHaveBeenCalledTimes(calls);
    const env = { ...h.env, ALERT_REGIONS: [{ ...seasideRegion, alertZones: ["ORZ222"] }] };
    const response = await h.worker.fetch(new Request("https://local.example.invalid" + snapshotPath), env);
    expect(await response.json()).toMatchObject({ status: "no-data", lastHeardAt: null, guidance: followOfficials });
  });

  it("handles multi-state packs and marks the NWS feed degraded when one state fails", async () => {
    const ntwcUrl = "https://www.tsunami.gov/events/xml/PHEBCAP.xml";
    const h = harness({ regions: [{ ...seasideRegion, nwsAreas: ["OR", "WA"], ntwcUrl }] });
    h.setNws(warning);
    h.fetch.mockImplementation(async (url, init) => url.includes("area=WA")
      ? new Response(null, { status: 502 }) : h.respond(url, init));
    vi.spyOn(console, "log").mockImplementation(() => {});
    await h.poll();
    expect(await h.snapshot()).toMatchObject({
      status: "ok", alerts: [{ id: "synthetic-nws-warning" }],
      feeds: { nws: { status: "failed" }, ntwc: { status: "ok" } }, guidance: followOfficials,
    });
    expect(h.fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.weather.gov/alerts/active?area=OR", "https://api.weather.gov/alerts/active?area=WA", ntwcUrl,
    ]);
  });

  it("keeps official text verbatim and labels the source, issued time and both practice statuses", async () => {
    const h = harness();
    h.setNws(warning, warning, advisory, watch, exercise, test);
    h.setNtwc(ntwcWarning);
    await h.poll();
    const snapshot = await h.snapshot();
    expect(snapshot).toMatchObject({
      status: "ok", lastHeardAt: "2026-01-02T02:02:00.000Z", expiresAt: "2026-01-02T02:21:00.000Z",
      feeds: { nws: { status: "ok" }, ntwc: { status: "ok" } },
    });
    expect(snapshot.guidance).toBeUndefined();
    expect(snapshot.alerts).toHaveLength(6);
    const byId = Object.fromEntries(snapshot.alerts.map((alert) => [alert.id, alert]));
    expect(byId["synthetic-nws-warning"]).toMatchObject({
      source: "nws", sourceLabel: "National Weather Service alert:", issuedAt: warning.properties.sent,
      practice: false, isLive: true,
      info: [{
        headline: warning.properties.headline, description: warning.properties.description,
        instruction: warning.properties.instruction,
      }],
    });
    expect(byId["synthetic-ntwc-warning"]).toMatchObject({
      source: "ntwc", sourceLabel: "National Tsunami Warning Center:", issuedAt: "2026-01-02T02:00:00Z",
      info: [{
        headline: " SYNTHETIC Tsunami Warning & drill ",
        description: "SYNTHETIC <coastal> exercise text.\nSecond line.",
        instruction: "  Follow the fictional drill procedure.\n",
      }],
    });
    expect(byId["synthetic-nws-advisory"].info[0].event).toBe("Coastal Flood Advisory");
    expect(byId["synthetic-nws-watch"].info[0].event).toBe("Flood Watch");
    expect(byId["synthetic-nws-exercise"]).toMatchObject({ status: "Exercise", practice: true, isLive: false });
    expect(byId["synthetic-nws-test"]).toMatchObject({ status: "Test", practice: true, isLive: false });
  });

  it("folds updates and geometry-free cancels across polls and suppresses upstream replays", async () => {
    const h = harness();
    h.setNws(warning);
    h.setNtwc(ntwcWarning);
    await h.poll();
    h.setTime(8);
    h.setNws(update, warning);
    await h.poll();
    expect((await h.snapshot()).alerts.map(({ id }) => id)).toEqual(["synthetic-nws-update", "synthetic-ntwc-warning"]);

    h.setTime(18);
    h.setNws(cancel);
    h.setNtwc(ntwcCancel);
    await h.poll();
    expect(await h.snapshot()).toMatchObject({ status: "no-data", guidance: followOfficials });

    h.setTime(20);
    h.setNws(warning, update);
    h.setNtwc(ntwcWarning);
    await h.poll();
    expect(await h.snapshot()).toMatchObject({ status: "no-data", guidance: followOfficials });
  });

  it("applies a geographic change and keeps practice cancellations isolated from live alerts", async () => {
    const h = harness();
    h.setNws(warning);
    await h.poll();
    h.setTime(8);
    const practiceUpdate = { ...update, properties: { ...update.properties, status: "Exercise" } };
    h.setNws(warning, practiceUpdate);
    await h.poll();
    expect((await h.snapshot()).alerts).toHaveLength(2);

    h.setTime(10);
    const movedUpdate = { ...update, geometry: null };
    h.setNws(warning, movedUpdate);
    await h.poll();
    expect(await h.snapshot()).toMatchObject({ status: "no-data", guidance: followOfficials });
  });

  it("keeps a changed update visible when a prior version has the same message identity", async () => {
    const h = harness();
    h.setNws(update);
    h.setTime(8);
    await h.poll();
    h.setTime(10);
    h.setNws(warning, { ...update, properties: { ...update.properties, headline: "SYNTHETIC revised text" } });
    await h.poll();
    expect((await h.snapshot()).alerts).toMatchObject([{
      id: "synthetic-nws-update", info: [{ headline: "SYNTHETIC revised text" }],
    }]);
  });

  it("uses real intersection, including crossing edges and full containment, and honors polygon holes", async () => {
    const h = harness();
    const outer = [[-124.03, 45.90], [-123.78, 45.90], [-123.78, 46.12], [-124.03, 46.12], [-124.03, 45.90]];
    const hole = [[-124.02, 45.92], [-124.02, 46.08], [-123.80, 46.08], [-123.80, 45.92], [-124.02, 45.92]];
    const outside = [[-124.2, 45.8], [-124.1, 45.8], [-124.1, 45.9], [-124.2, 45.8]];
    const enclosing = {
      ...warning, geometry: { type: "MultiPolygon", coordinates: [[outside], [outer]] },
      properties: { ...warning.properties, id: "enclosing" },
    };
    const withHole = {
      ...watch, geometry: { type: "Polygon", coordinates: [outer, hole] },
    };
    const outsideButMatchesZone = { ...advisory, geometry: { type: "Polygon", coordinates: [outside] } };
    h.setNws(enclosing, warning, withHole, outsideButMatchesZone);
    await h.poll();
    expect((await h.snapshot()).alerts.map(({ id }) => id)).toEqual(["enclosing", "synthetic-nws-warning"]);
  });

  it("accepts configured zone codes for null geometry and no longer uses the defaults when overridden", async () => {
    const h = harness({ alertZones: [" orz102 "] });
    h.setNws(advisory, watch, { ...test, properties: { ...test.properties, geocode: { UGC: ["ORZ102"] } } });
    await h.poll();
    expect(await h.snapshot()).toMatchObject({
      status: "ok", alerts: [{ id: "synthetic-nws-test", practice: true }], guidance: followOfficials,
    });
  });

  it.each([
    ["geocode", "<areaDesc>Synthetic coastal area</areaDesc><geocode><valueName>UGC</valueName><value>ORZ101</value></geocode>"],
    ["coastal segment", "<areaDesc>Northern Oregon coast</areaDesc>"],
  ])("keeps a multi-area NTWC warning whose Seaside area matches by %s", async (_, seasideArea) => {
    const h = harness();
    h.setNtwc(ntwcWarning.replace(/<area>[\s\S]*?<\/area>/, `
      <area>
        <areaDesc>Synthetic distant area</areaDesc>
        <polygon>48.0,-125.0 48.0,-124.0 48.5,-124.0 48.0,-125.0</polygon>
      </area>
      <area>${seasideArea}</area>
    `));
    await h.poll();
    expect((await h.snapshot()).alerts).toMatchObject([{
      id: "synthetic-ntwc-warning", info: [{ event: "Tsunami Warning" }],
    }]);
  });

  it("preserves unrelated NTWC messages when a new bulletin covers another region", async () => {
    const h = harness();
    h.setNtwc(ntwcWarning);
    await h.poll();
    h.setTime(2);
    h.setNtwc(distantNtwc.replace("synthetic-ntwc-warning", "synthetic-unrelated-event"));
    await h.poll();
    expect((await h.snapshot()).alerts).toMatchObject([{ id: "synthetic-ntwc-warning" }]);
  });

  it("does not extend an NTWC alert with no expiry after an unrelated bulletin arrives", async () => {
    const h = harness();
    h.setNtwc(ntwcWarning.replace(/<expires>.*<\/expires>/, ""));
    await h.poll();
    expect((await h.snapshot()).alerts).toHaveLength(1);
    h.setTime(2);
    h.setNtwc(distantNtwc.replace("synthetic-ntwc-warning", "synthetic-unrelated-event"));
    await h.poll();
    expect(await h.snapshot()).toMatchObject({ status: "no-data", guidance: followOfficials });
  });

  it("keeps the last good alerts through failures and expires each one on reads without a poll", async () => {
    const h = harness();
    h.setNws({ ...warning, properties: { ...warning.properties, expires: "2026-01-02T02:12:00Z" } });
    h.setNtwc(ntwcWarning);
    await h.poll();
    h.setTime(2);
    h.fetch.mockImplementation(async () => { throw new Error("synthetic upstream failure"); });
    vi.spyOn(console, "log").mockImplementation(() => {});
    await h.poll();
    const stale = await h.snapshot();
    expect(stale).toMatchObject({
      status: "ok", expiresAt: "2026-01-02T02:12:00.000Z", guidance: followOfficials,
      feeds: {
        nws: { status: "stale", lastHeardAt: "2026-01-02T02:02:00.000Z" },
        ntwc: { status: "stale", lastHeardAt: "2026-01-02T02:02:00.000Z" },
      },
    });
    expect(stale.alerts).toHaveLength(2);

    h.setTime(10);
    expect((await h.snapshot()).alerts.map(({ id }) => id)).toEqual(["synthetic-ntwc-warning"]);
    h.setTime(118);
    expect(await h.snapshot()).toMatchObject({
      status: "no-data", lastHeardAt: "2026-01-02T02:02:00.000Z", guidance: followOfficials,
    });
  });

  it("marks an unheard failure independently and recovers without discarding the healthy feed", async () => {
    const h = harness();
    h.setNws(warning);
    h.fetch.mockImplementationOnce(async () => new Response("Bad Gateway", { status: 502 }));
    h.setNtwc(ntwcWarning);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await h.poll();
    expect(await h.snapshot()).toMatchObject({
      status: "ok", alerts: [{ source: "ntwc" }], guidance: followOfficials,
      feeds: { nws: { status: "failed", lastHeardAt: null }, ntwc: { status: "ok" } },
    });
    h.setTime(2);
    await h.poll();
    expect((await h.snapshot()).guidance).toBeUndefined();
    expect((await h.snapshot()).feeds.nws).toMatchObject({ status: "ok", lastHeardAt: "2026-01-02T02:04:00.000Z" });
  });

  it("treats a partial NWS parse as stale and applies valid cancellations in that response", async () => {
    const h = harness();
    h.setNws(update);
    h.setTime(8);
    await h.poll();
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.setTime(18);
    h.setNws(null, cancel);
    await h.poll();
    expect(await h.snapshot()).toMatchObject({
      status: "no-data", guidance: followOfficials,
      feeds: { nws: { status: "stale", lastHeardAt: "2026-01-02T02:10:00.000Z" } },
    });
  });

  it("marks silent feeds stale on reads and stops showing messages without an official expiry", async () => {
    const h = harness();
    h.setNws({ ...warning, properties: { ...warning.properties, expires: null } });
    h.setNtwc(ntwcWarning);
    await h.poll();
    h.setTime(19);
    expect(await h.snapshot()).toMatchObject({
      status: "ok", alerts: [{ source: "ntwc" }], guidance: followOfficials,
      feeds: { nws: { status: "stale" }, ntwc: { status: "stale" } },
    });
  });

  it("shows follow officials before the first poll and after a valid empty active listing", async () => {
    const h = harness();
    expect(await h.snapshot()).toMatchObject({ status: "no-data", lastHeardAt: null, guidance: followOfficials });
    h.setNws(warning);
    await h.poll();
    h.setTime(2);
    h.setNws();
    await h.poll();
    expect(await h.snapshot()).toMatchObject({
      status: "no-data", lastHeardAt: "2026-01-02T02:04:00.000Z", guidance: followOfficials,
    });
  });

  it("writes immediately on changes and waits at least fifteen minutes for an unchanged heartbeat", async () => {
    const h = harness();
    const put = vi.spyOn(h.kv, "put");
    h.setNws(warning, advisory);
    await h.poll();
    h.setNws(advisory, warning);
    for (let minutes = 2; minutes <= 14; minutes += 2) {
      h.setTime(minutes);
      await h.poll();
    }
    expect(put).toHaveBeenCalledOnce();
    h.setTime(16);
    await h.poll();
    expect(put).toHaveBeenCalledTimes(2);
    expect((await h.snapshot()).feeds.nws.lastHeardAt).toBe("2026-01-02T02:18:00.000Z");
    h.setTime(18);
    h.setNws(cancel);
    await h.poll();
    expect(put).toHaveBeenCalledTimes(3);
  });

  it("keeps each region's heartbeat independent of writes for other regions", async () => {
    const h = harness({ regions: [seasideRegion, harbor], defaultPackId: seasideRegion.packId });
    const harborPath = snapshotPath + "/" + harbor.packId;
    const harborLastHeard = async () => (await (await h.request(harborPath)).json()).feeds.nws.lastHeardAt;
    h.setNws(warning);
    await h.poll();
    h.setTime(2);
    h.setNws(advisory);
    await h.poll();
    expect((await h.snapshot()).feeds.nws.lastHeardAt).toBe("2026-01-02T02:04:00.000Z");
    expect(await harborLastHeard()).toBe("2026-01-02T02:02:00.000Z");
    h.setTime(16);
    await h.poll();
    expect(await harborLastHeard()).toBe("2026-01-02T02:18:00.000Z");
    expect((await h.snapshot()).feeds.nws.lastHeardAt).toBe("2026-01-02T02:04:00.000Z");
  });

  it("coalesces overlapping ticks and skips sequential replays of a stored slot", async () => {
    const h = harness();
    const put = vi.spyOn(h.kv, "put");
    await Promise.all([h.poll(), h.poll()]);
    await h.poll();
    h.setTime(1);
    await h.poll();
    expect(put).toHaveBeenCalledOnce();
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("uses at most 720 writes in a full day of changing alerts across regions", async () => {
    const h = harness({ regions: [seasideRegion, harbor], defaultPackId: seasideRegion.packId });
    const put = vi.spyOn(h.kv, "put");
    for (let minutes = 0; minutes < 1440; minutes += 2) {
      h.setTime(minutes);
      h.setNws({
        ...warning,
        properties: { ...warning.properties, expires: "2026-01-05T00:00:00Z", headline: "SYNTHETIC " + minutes },
      });
      await h.poll();
    }
    expect(put).toHaveBeenCalledTimes(720);
    expect(put.mock.calls.every(([key]) => key === snapshotKey)).toBe(true);
  });
});

describe("feed bounds and no retention", () => {
  it("rejects an oversized Content-Length, oversized streamed chunks and a CAP DTD", async () => {
    const h = harness();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const cleanup = vi.fn();
    const body = () => new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); },
      cancel: cleanup,
    });
    h.fetch.mockImplementationOnce(async () => new Response(body(), {
      headers: { "Content-Length": String(2 * 1024 * 1024 + 1) },
    }));
    h.setNtwc(ntwcWarning.replace("<alert", '<!DOCTYPE alert [<!ENTITY x SYSTEM "https://example.invalid">]><alert'));
    await h.poll();
    expect((await h.snapshot()).feeds).toMatchObject({ nws: { status: "failed" }, ntwc: { status: "failed" } });
    h.setNtwc(ntwcWarning);
    h.setTime(2);
    h.fetch.mockImplementationOnce(async () => new Response(body(), { headers: { "Content-Length": "10" } }));
    await h.poll();
    expect((await h.snapshot()).feeds).toMatchObject({ nws: { status: "failed" }, ntwc: { status: "ok" } });
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("times out a stalled response body, cancels it, and persists the other feed", async () => {
    vi.useFakeTimers();
    const h = harness();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const cancel = vi.fn();
    h.setNtwc(ntwcWarning);
    h.fetch.mockImplementationOnce(async (_url, init) => {
      expect(init.signal?.aborted).toBe(false);
      return new Response(new ReadableStream({ cancel }));
    });
    const pending = h.poll();
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(h.fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(await h.snapshot()).toMatchObject({
      feeds: { nws: { status: "failed" }, ntwc: { status: "ok" } },
      alerts: [{ source: "ntwc" }], guidance: followOfficials,
    });
  });

  it("ignores location queries on every route and retains only public feeds in KV and fixed log fields", async () => {
    const h = harness();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stored = vi.spyOn(h.kv, "put");
    h.r2.store("seaside/v1/fixture.txt", "synthetic", "artifact");
    h.setNws(warning);
    await h.poll();

    const query = "?lat=11.14567&lon=12.24567&location=private-query";
    const headers = { "User-Agent": "private-agent", "CF-Connecting-IP": "203.0.113.88" };
    for (const path of ["/api/health", snapshotPath, "/packs/seaside/v1/fixture.txt", "/not-found"]) {
      const plain = await h.request(path);
      const withQuery = await h.request(path + query, { headers });
      expect(withQuery.status).toBe(plain.status);
      expect(await withQuery.text()).toBe(await plain.text());
    }
    expect(stored).toHaveBeenCalledOnce();
    h.setTime(2);
    h.fetch.mockRejectedValueOnce(new Error("private-query private-agent 203.0.113.88"));
    await h.poll();
    vi.spyOn(h.kv, "get").mockRejectedValueOnce(new Error("failed on URL " + query));
    expect((await h.request(snapshotPath + query, { headers })).status).toBe(503);
    expect(log).toHaveBeenCalledTimes(2);
    const privateData = /private-query|private-agent|203\.0\.113\.88|11\.14567|12\.24567|local\.example\.invalid/;
    for (const [line] of log.mock.calls) {
      expect(Object.keys(JSON.parse(line)).every((key) => ["route", "status", "error"].includes(key))).toBe(true);
      expect(line).not.toMatch(privateData);
    }
    expect(stored).toHaveBeenCalledTimes(2);
    for (const [key, value] of stored.mock.calls) {
      expect(key).toMatch(/^(alerts|weather):/);
      expect(value).not.toMatch(privateData);
      expect(value).not.toMatch(/"(?:request|query|url|ip|ua|lat|lon|userAgent|userLocation)"\s*:/i);
    }
  });
});

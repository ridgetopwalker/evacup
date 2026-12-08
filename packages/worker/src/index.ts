/**
 * Cloudflare Worker entry point for EvacUp's small backend.
 *
 * It does two jobs and keeps no user data:
 * 1. Every two minutes (cron), it polls official alert feeds (NWS and the
 *    National Tsunami Warning Center) and stores a combined snapshot in KV
 *    (Cloudflare's key-value store). Only public feed data is stored.
 * 2. It serves three GET routes: health, the alert snapshot, and pack files
 *    from R2 object storage.
 *
 * Privacy by design: no route reads the query string or any location. The app
 * downloads the whole snapshot for its area and decides relevance on the
 * device. Logs carry only fixed labels (see the logging helper). See
 * docs/ARCHITECTURE.md "Local Worker".
 */
import { servePack } from "./packs.js";
import type { PackBucket } from "./packs.js";
import { safeLog } from "./safe-log.js";
import type { SafeLogFields } from "./safe-log.js";
import { decodeSnapshot, followOfficials, pollAlerts, readRegionSnapshot, snapshotView, validTime } from "./alert-snapshot.js";
import type { AlertGuidance, AlertPollerOptions, SnapshotFeedState } from "./alert-snapshot.js";
import { loadAlertRegions } from "./alert-regions.js";
import type { AlertRegionConfig } from "./alert-regions.js";
import type { AlertFeed } from "./alert-feeds.js";

export type { AlertRegionConfig } from "./alert-regions.js";
export type { AlertFeed, AlertFeedFetch } from "./alert-feeds.js";
export type { AlertGuidance, AlertPollerOptions, SnapshotAlert, SnapshotFeedState } from "./alert-snapshot.js";

/** Legacy (M0) snapshot format, still served when the Worker runs without the regional poller. */
export interface AlertSnapshot {
  readonly status: "ok";
  readonly lastHeardAt: string;
  readonly expiresAt: string;
  readonly alerts: readonly unknown[];
  readonly feeds?: Readonly<Record<AlertFeed, SnapshotFeedState>>;
  readonly guidance?: AlertGuidance;
}

/** Legacy (M0) source that returns a ready-made snapshot. */
export interface AlertFetcher {
  fetchSnapshot(): Promise<AlertSnapshot>;
}

/** Resources and settings Cloudflare passes to the Worker (see wrangler.toml). */
export interface WorkerBindings {
  readonly ALERTS_KV: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
  };
  readonly PACKS_R2: PackBucket;
  readonly ALERT_REGIONS?: string | readonly AlertRegionConfig[];
  readonly DEFAULT_ALERT_REGION?: string;
  readonly ALERT_ZONES?: string;
  /** @deprecated Use ALERT_ZONES. Overrides apply only to the configured default pack. */
  readonly SEASIDE_ALERT_ZONES?: string;
}

export const snapshotKey = "alerts:snapshot";
export const lastHeardKey = "alerts:last-heard-at";

/** Shape and time sanity check for a legacy snapshot read back from storage. */
function validSnapshot(value: unknown): value is AlertSnapshot {
  if (typeof value !== "object" || value === null) return false;
  return "status" in value && value.status === "ok" && "alerts" in value && Array.isArray(value.alerts)
    && "lastHeardAt" in value && validTime(value.lastHeardAt)
    && "expiresAt" in value && validTime(value.expiresAt)
    && Date.parse(value.expiresAt) > Date.parse(value.lastHeardAt);
}

/** JSON response that browsers and CDNs must not cache, so a stale alert is never replayed from a cache. */
function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Legacy snapshot route. Serves the stored snapshot only while it has alerts and
 * is current (heard no later than now and not yet expired); otherwise "no-data" with
 * follow-officials guidance and the latest known poll time.
 */
async function getLegacyAlerts(kv: WorkerBindings["ALERTS_KV"], now: number): Promise<Response> {
  const stored = decodeSnapshot(await kv.get(snapshotKey));
  const snapshot = validSnapshot(stored) ? stored : null;
  if (snapshot && snapshot.alerts.length && Date.parse(snapshot.lastHeardAt) <= now
    && Date.parse(snapshot.expiresAt) > now) return json(snapshot);
  const marker = await kv.get(lastHeardKey);
  const candidates = [snapshot?.lastHeardAt, marker].filter(
    (time): time is string => validTime(time) && Date.parse(time) <= now,
  );
  const lastHeardAt = candidates.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  return json({
    status: "no-data", lastHeardAt, guidance: followOfficials,
  });
}

const snapshotPath = "/api/alerts/snapshot";

/** Maps a path to one of a fixed set of route labels, which is all that is ever logged. */
function routeFor(path: string): SafeLogFields["route"] {
  if (path === "/api/health") return "health";
  if (path === snapshotPath || path.startsWith(snapshotPath + "/")) return "snapshot";
  return path.startsWith("/packs/") ? "pack" : "other";
}

/**
 * Builds the Worker handlers. Dependencies (clock, fetch, region config) are
 * injectable so tests can replay synthetic feeds offline.
 *
 * @param fetcher Legacy snapshot source (M0); unused when `poller` is given.
 * @param now Clock in epoch milliseconds.
 * @param poller Regional alert poller settings; when absent the Worker stays
 *   in legacy mode.
 */
export function createWorker(fetcher?: AlertFetcher, now: () => number = () => Date.now(), poller?: AlertPollerOptions) {
  const polling = new WeakSet<WorkerBindings["ALERTS_KV"]>();
  /** Region config: explicit poller options win over environment bindings; zone overrides apply to the default pack only. */
  function registry(env: WorkerBindings) {
    return loadAlertRegions(poller?.regions ?? env.ALERT_REGIONS, poller?.defaultPackId ?? env.DEFAULT_ALERT_REGION,
      poller?.alertZones ?? env.ALERT_ZONES?.split(",") ?? poller?.seasideZones ?? env.SEASIDE_ALERT_ZONES?.split(","));
  }
  return {
    async fetch(request: Request, env: WorkerBindings): Promise<Response> {
      // Routing and responses are independent of the query string on every endpoint.
      const { pathname } = new URL(request.url);
      const route = routeFor(pathname);
      if (route === "other") return new Response(null, { status: 404 });
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      try {
        if (route === "health") return json({ status: "ok" });
        if (route === "snapshot") {
          // "/api/alerts/snapshot" serves the default region; "/api/alerts/snapshot/<packId>"
          // a specific one. An unknown pack ID yields the no-data view, not an error.
          if (!poller && pathname === snapshotPath) return await getLegacyAlerts(env.ALERTS_KV, now());
          const config = poller && registry(env);
          const packId = pathname === snapshotPath ? config && config.defaultId : pathname.slice(snapshotPath.length + 1);
          const region = packId && config && config.regions.get(packId);
          const snapshot = region ? readRegionSnapshot(await env.ALERTS_KV.get(snapshotKey), region) : null;
          return json(snapshotView(snapshot, now()));
        }
        return await servePack(request, pathname.slice("/packs/".length), env.PACKS_R2);
      } catch {
        // Storage failures return a fixed 503. Snapshot callers still get a well-formed
        // no-data body with follow-officials guidance so the app has something to show.
        safeLog({ route, status: 503, error: "storage" });
        if (route === "snapshot") return json(poller ? snapshotView(null, now()) : {
          status: "no-data", lastHeardAt: null, guidance: followOfficials,
        }, 503);
        return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
      }
    },

    async scheduled(controller: ScheduledController, env: WorkerBindings): Promise<void> {
      if (poller) {
        const kv = env.ALERTS_KV;
        // A failed poll is not retried by the platform; the next cron tick two minutes
        // later is the retry. The WeakSet prevents overlapping polls within this
        // isolate only; pollAlerts also skips a tick that was already written.
        controller.noRetry();
        if (polling.has(kv)) return;
        polling.add(kv);
        try {
          const config = registry(env);
          if (config) await pollAlerts(kv, snapshotKey, config.regions, poller.fetch, controller.scheduledTime, now);
        } catch {
          safeLog({ route: "scheduled", error: "poll" });
        } finally {
          polling.delete(kv);
        }
        return;
      }
      if (!fetcher) return;
      try {
        const snapshot = await fetcher.fetchSnapshot();
        if (!validSnapshot(snapshot) || Date.parse(snapshot.lastHeardAt) > now()
          || Date.parse(snapshot.expiresAt) <= now()) return;
        const snapshotTime = Date.parse(snapshot.lastHeardAt);
        const marker = await env.ALERTS_KV.get(lastHeardKey);
        if (validTime(marker) && Date.parse(marker) > snapshotTime) return;
        await env.ALERTS_KV.put(lastHeardKey, snapshot.lastHeardAt);
        await env.ALERTS_KV.put(snapshotKey, JSON.stringify(snapshot));
      } catch {
        safeLog({ route: "scheduled", error: "poll" });
      }
    },
  } satisfies ExportedHandler<WorkerBindings>;
}

// Production entry: regional poller using the platform fetch. Regions come from the ALERT_REGIONS binding.
export default createWorker(undefined, undefined, {
  fetch: (url, init) => fetch(url, init),
});

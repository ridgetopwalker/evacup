import { servePack } from "./packs.js";
import type { PackBucket } from "./packs.js";
import { safeLog } from "./safe-log.js";
import type { SafeLogFields } from "./safe-log.js";

export interface AlertSnapshot {
  readonly status: "ok";
  readonly lastHeardAt: string;
  readonly expiresAt: string;
  readonly alerts: readonly unknown[];
}

export interface AlertFetcher {
  fetchSnapshot(): Promise<AlertSnapshot>;
}

export interface WorkerBindings {
  readonly ALERTS_KV: {
    get(key: string): Promise<string | null>;
    put(key: string, value: string): Promise<void>;
  };
  readonly PACKS_R2: PackBucket;
}

export const snapshotKey = "alerts:snapshot";
export const lastHeardKey = "alerts:last-heard-at";

function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
}

function validSnapshot(value: unknown): value is AlertSnapshot {
  if (typeof value !== "object" || value === null) return false;
  return "status" in value && value.status === "ok" && "alerts" in value && Array.isArray(value.alerts)
    && "lastHeardAt" in value && validTime(value.lastHeardAt)
    && "expiresAt" in value && validTime(value.expiresAt)
    && Date.parse(value.expiresAt) > Date.parse(value.lastHeardAt);
}

function decodeSnapshot(raw: string | null): AlertSnapshot | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return validSnapshot(value) ? value : null;
  } catch {
    return null;
  }
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

async function getAlerts(kv: WorkerBindings["ALERTS_KV"], now: number): Promise<Response> {
  const snapshot = decodeSnapshot(await kv.get(snapshotKey));
  if (snapshot && snapshot.alerts.length && Date.parse(snapshot.lastHeardAt) <= now
    && Date.parse(snapshot.expiresAt) > now) return json(snapshot);
  const marker = await kv.get(lastHeardKey);
  const candidates = [snapshot?.lastHeardAt, marker].filter(
    (time): time is string => validTime(time) && Date.parse(time) <= now,
  );
  const lastHeardAt = candidates.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  return json({ status: "no-data", lastHeardAt });
}

function routeFor(path: string): SafeLogFields["route"] {
  if (path === "/api/health") return "health";
  if (path === "/api/alerts/snapshot") return "snapshot";
  return path.startsWith("/packs/") ? "pack" : "other";
}

export function createWorker(fetcher?: AlertFetcher, now: () => number = Date.now) {
  return {
    async fetch(request: Request, env: WorkerBindings): Promise<Response> {
      const { pathname } = new URL(request.url);
      const route = routeFor(pathname);
      if (route === "other") return new Response(null, { status: 404 });
      if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
      try {
        if (route === "health") return json({ status: "ok" });
        if (route === "snapshot") return await getAlerts(env.ALERTS_KV, now());
        return await servePack(request, pathname.slice("/packs/".length), env.PACKS_R2);
      } catch {
        safeLog({ route, status: 503, error: "storage" });
        if (route === "snapshot") return json({ status: "no-data", lastHeardAt: null }, 503);
        return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
      }
    },

    async scheduled(_controller: ScheduledController, env: WorkerBindings): Promise<void> {
      // M0 has no upstream adapter. Future NWS/NTWC polling must run no more often than every 30 s.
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

export default createWorker() satisfies ExportedHandler<{
  ALERTS_KV: KVNamespace;
  PACKS_R2: R2Bucket;
}>;

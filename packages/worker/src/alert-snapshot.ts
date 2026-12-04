import { deduplicateAlerts, getActiveAlerts, isRecord } from "@evacup/core";
import type { CapAlert, CapInfo } from "@evacup/core";
import { fetchAlerts, ntwcFeedUrl, nwsFeedUrl } from "./alert-feeds.js";
import type { AlertFeed, AlertFeedFetch } from "./alert-feeds.js";
import { filterAlertArea } from "./alert-area.js";
import type { AlertRegion, AlertRegionConfig } from "./alert-regions.js";
import { safeLog } from "./safe-log.js";

const feedIds = ["nws", "ntwc"] as const;
const sourceLabels = {
  nws: "National Weather Service alert:",
  ntwc: "National Tsunami Warning Center:",
} as const;
const heartbeatMs = 15 * 60_000;
const intervalMs = 2 * 60_000;
// Allow the next cron after the heartbeat threshold and one late/missed tick.
const freshnessMs = heartbeatMs + 2 * intervalMs;
const controlHistoryChars = 262_144;

export interface SnapshotFeedState {
  readonly status: "ok" | "failed" | "stale";
  readonly lastHeardAt: string | null;
  readonly expiresAt: string | null;
}

export interface SnapshotAlert extends CapAlert {
  readonly source: AlertFeed;
  readonly sourceLabel: typeof sourceLabels[AlertFeed];
  readonly issuedAt: string;
  readonly practice: boolean;
}

export interface AlertGuidance {
  readonly label: "EvacUp guidance:";
  readonly status: "follow-officials";
  readonly message: "Follow official instructions.";
}

export const followOfficials: AlertGuidance = {
  label: "EvacUp guidance:",
  status: "follow-officials",
  message: "Follow official instructions.",
};

export interface AlertPollerOptions {
  readonly fetch: AlertFeedFetch;
  readonly regions?: readonly AlertRegionConfig[];
  readonly defaultPackId?: string;
  readonly alertZones?: readonly string[];
  /** @deprecated Use alertZones. Overrides apply only to the configured default pack. */
  readonly seasideZones?: readonly string[];
}

interface StoredFeed extends SnapshotFeedState {
  readonly messages: readonly CapAlert[];
}

interface StoredRegion {
  readonly configuration: string;
  readonly writtenAt: number;
  readonly feeds: Readonly<Record<AlertFeed, StoredFeed>>;
}

interface StoredSnapshot {
  readonly version: 3;
  readonly slot: number;
  readonly writtenAt: number;
  readonly regions: Record<string, unknown>;
}

interface AlertKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

const unheard: StoredFeed = { status: "stale", lastHeardAt: null, expiresAt: null, messages: [] };

export function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
}

function isStoredFeed(value: unknown): value is StoredFeed {
  if (value === null || typeof value !== "object" || !("messages" in value) || !Array.isArray(value.messages)) {
    return false;
  }
  return "status" in value && (value.status === "ok" || value.status === "failed" || value.status === "stale")
    && "lastHeardAt" in value && (value.lastHeardAt === null || validTime(value.lastHeardAt))
    && "expiresAt" in value && (value.expiresAt === null || validTime(value.expiresAt))
    && value.messages.every((alert) => alert && typeof alert.id === "string"
      && typeof alert.contentHash === "string" && validTime(alert.sent)
      && Array.isArray(alert.references) && alert.references.every((ref: unknown) => ref && typeof ref === "object")
      && Array.isArray(alert.info) && alert.info.every((info: unknown) => info && typeof info === "object"));
}

export function decodeSnapshot(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function decodeStoredSnapshot(raw: string | null): StoredSnapshot | null {
  const value = decodeSnapshot(raw);
  if (!isRecord(value) || value.version !== 3 || typeof value.slot !== "number" || !Number.isSafeInteger(value.slot)
    || typeof value.writtenAt !== "number" || !Number.isSafeInteger(value.writtenAt)
    || !isRecord(value.regions)) return null;
  return { version: 3, slot: value.slot, writtenAt: value.writtenAt, regions: value.regions };
}

function storedRegion(snapshot: StoredSnapshot | null, region: AlertRegion): StoredRegion | null {
  if (!snapshot || !Object.hasOwn(snapshot.regions, region.packId)) return null;
  const value = snapshot.regions[region.packId];
  if (!isRecord(value) || value.configuration !== region.configuration || typeof value.writtenAt !== "number"
    || !Number.isSafeInteger(value.writtenAt) || !isRecord(value.feeds)
    || !isStoredFeed(value.feeds.nws) || !isStoredFeed(value.feeds.ntwc)) return null;
  return {
    configuration: region.configuration, writtenAt: value.writtenAt,
    feeds: { nws: value.feeds.nws, ntwc: value.feeds.ntwc },
  };
}

export function readRegionSnapshot(raw: string | null, region: AlertRegion): StoredRegion | null {
  return storedRegion(decodeStoredSnapshot(raw), region);
}

function eventTime(value: string | null): number {
  return value === null ? -Infinity : Date.parse(value);
}

function infoExpiry(info: CapInfo, freshnessDeadline: number): number {
  return info.expires ? Date.parse(info.expires) : freshnessDeadline;
}

function referenceControls(messages: readonly CapAlert[]): CapAlert[] {
  return deduplicateAlerts(messages.filter((alert) =>
    (alert.msgType === "Cancel" || alert.msgType === "Update") && alert.references.length > 0,
  )).map((alert) => ({ ...alert, info: [] }));
}

function retainControls(controls: CapAlert[]): CapAlert[] {
  const retained: CapAlert[] = [];
  let budget = controlHistoryChars;
  for (const control of controls.sort((a, b) => messageOrder(b, a))) {
    const size = JSON.stringify(control).length;
    if (size > budget) continue;
    budget -= size;
    retained.push(control);
  }
  return retained;
}

function messageOrder(a: CapAlert, b: CapAlert): number {
  return Date.parse(a.sent) - Date.parse(b.sent) || a.id.localeCompare(b.id)
    || a.contentHash.localeCompare(b.contentHash);
}

function updateFeed(
  feed: AlertFeed, previous: StoredFeed, poll: Awaited<ReturnType<typeof fetchAlerts>>, now: number,
  region: AlertRegion,
): StoredFeed {
  const lastHeardAt = poll.complete ? new Date(now).toISOString() : previous.lastHeardAt;
  const expiresAt = poll.complete ? new Date(now + freshnessMs).toISOString() : previous.expiresAt;
  const status = poll.complete ? "ok" : lastHeardAt === null ? "failed" : "stale";
  const incoming = poll.alerts.filter((alert) => alert.scope === "Public" && Date.parse(alert.sent) <= now
    && (alert.status === "Actual" || alert.status === "Exercise" || alert.status === "Test"));
  // An NWS listing is authoritative for presence only when every feature parsed.
  // NTWC supplies one bulletin. Earlier unrelated bulletins need their own expiry to remain current.
  const relevant = incoming.map((alert) => filterAlertArea(alert, feed, region));
  const received = new Set(relevant.map((alert) => JSON.stringify([alert.id, alert.contentHash])));
  const carried = feed === "nws" && poll.complete ? [] : previous.messages.flatMap((alert) => {
    if (received.has(JSON.stringify([alert.id, alert.contentHash]))) return [];
    const info = poll.complete ? alert.info.filter((entry) => entry.expires) : alert.info;
    return info.length ? [{ ...alert, info }] : [];
  });
  const pastControls = referenceControls(previous.messages);
  // Historical controls suppress their references without replacing the active version of an update.
  const suppressions = pastControls.map((alert) => ({ ...alert, msgType: "Cancel" as const }));
  const deadline = eventTime(expiresAt);
  const active = getActiveAlerts([...carried, ...relevant, ...suppressions], new Date(now).toISOString()).flatMap((alert) => {
    const info = alert.info.filter((entry) => infoExpiry(entry, deadline) > now);
    return info.length ? [{ ...alert, info }] : [];
  });
  // Full messages take precedence over their reference-only copies.
  const controls = retainControls(referenceControls([...pastControls, ...incoming]));
  const messages = [...deduplicateAlerts([...active, ...controls])].sort(messageOrder);
  return { status, lastHeardAt, expiresAt, messages };
}

export async function pollAlerts(
  kv: AlertKv, key: string, regions: ReadonlyMap<string, AlertRegion>, fetch: AlertFeedFetch,
  scheduledTime: number, clock: () => number,
): Promise<void> {
  if (!regions.size) return;
  const slot = Math.floor(scheduledTime / intervalMs);
  const previous = decodeStoredSnapshot(await kv.get(key));
  if (previous && previous.slot >= slot) return;

  const downloads = new Map<string, ReturnType<typeof fetchAlerts>>();
  function download(feed: AlertFeed, url: string) {
    const pending = downloads.get(url) ?? fetchAlerts(feed, url, fetch);
    downloads.set(url, pending);
    return pending;
  }
  const polls = await Promise.all([...regions.values()].map(async (region) => {
    const [nwsAreas, ntwc] = await Promise.all([
      Promise.all(region.nwsAreas.map((area) => download("nws", nwsFeedUrl(area)))),
      download("ntwc", region.ntwcUrl ?? ntwcFeedUrl),
    ]);
    const nws = { complete: nwsAreas.every(({ complete }) => complete), alerts: nwsAreas.flatMap(({ alerts }) => alerts) };
    return { region, nws, ntwc };
  }));
  if (polls.some(({ nws, ntwc }) => !nws.complete || !ntwc.complete)) safeLog({ route: "scheduled", error: "poll" });
  const now = clock();
  if (previous && now < previous.writtenAt) return;

  let changed = !previous || Object.keys(previous.regions).length !== regions.size;
  const states = polls.map(({ region, nws, ntwc }) => {
    const before = storedRegion(previous, region);
    const feeds = {
      nws: updateFeed("nws", before?.feeds.nws ?? unheard, nws, now, region),
      ntwc: updateFeed("ntwc", before?.feeds.ntwc ?? unheard, ntwc, now, region),
    };
    const updated = !before || feedIds.some((id) => before.feeds[id].status !== feeds[id].status
      || JSON.stringify(before.feeds[id].messages) !== JSON.stringify(feeds[id].messages));
    const heartbeat = before && (nws.complete || ntwc.complete) && now - before.writtenAt >= heartbeatMs;
    if (!updated && !heartbeat) return [region.packId, before] as const;
    changed = true;
    return [region.packId, { configuration: region.configuration, writtenAt: now, feeds }] as const;
  });
  if (changed) {
    const snapshot: StoredSnapshot = { version: 3, slot, writtenAt: now, regions: Object.fromEntries(states) };
    await kv.put(key, JSON.stringify(snapshot));
  }
}

export function snapshotView(snapshot: StoredRegion | null, now: number) {
  if (snapshot && snapshot.writtenAt > now) snapshot = null;
  const readFeed = (id: AlertFeed): SnapshotFeedState => {
    const { status, lastHeardAt, expiresAt } = snapshot?.feeds[id] ?? unheard;
    const fresh = eventTime(expiresAt) > now;
    return { status: status === "ok" && !fresh ? "stale" : status, lastHeardAt, expiresAt };
  };
  const feeds = { nws: readFeed("nws"), ntwc: readFeed("ntwc") };
  const transitions: number[] = [];
  const alerts: SnapshotAlert[] = feedIds.flatMap((id) => {
    const { status, expiresAt, messages } = snapshot?.feeds[id] ?? unheard;
    const deadline = eventTime(expiresAt);
    if (status === "ok" && deadline > now) transitions.push(deadline);
    return messages.flatMap((alert) => {
      const info = alert.info.filter((entry) => {
        const expiry = infoExpiry(entry, deadline);
        if (expiry > now) transitions.push(expiry);
        return expiry > now;
      });
      return info.length ? [{
        ...alert, info, source: id, sourceLabel: sourceLabels[id], issuedAt: alert.sent,
        practice: alert.status === "Exercise" || alert.status === "Test",
      }] : [];
    });
  });
  const times = [feeds.nws.lastHeardAt, feeds.ntwc.lastHeardAt];
  const lastHeardAt = times.filter((value) => eventTime(value) <= now && value !== null)
    .sort((a, b) => eventTime(b) - eventTime(a))[0] ?? null;
  const expiresAt = transitions.length ? new Date(Math.min(...transitions)).toISOString() : null;
  if (alerts.length === 0) return { status: "no-data", lastHeardAt, expiresAt, feeds, guidance: followOfficials };
  const guidance = !alerts.some((alert) => alert.isLive) || feedIds.some((id) => feeds[id].status !== "ok")
    ? followOfficials : undefined;
  return { status: "ok", lastHeardAt, expiresAt, feeds, alerts, guidance };
}

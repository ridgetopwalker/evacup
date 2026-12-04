import { deduplicateAlerts, getActiveAlerts } from "@evacup/core";
import type { CapAlert, CapInfo } from "@evacup/core";
import { fetchAlerts } from "./alert-feeds.js";
import type { AlertFeed, AlertFeedFetch } from "./alert-feeds.js";
import { filterAlertArea } from "./seaside-alert-area.js";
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
  /** Default codes are ORZ101 and ORC007. Confirm against the Seaside pack in T1. */
  readonly seasideZones?: readonly string[];
}

interface StoredFeed extends SnapshotFeedState {
  readonly messages: readonly CapAlert[];
}

interface StoredSnapshot {
  readonly version: 2;
  readonly slot: number;
  readonly writtenAt: number;
  readonly feeds: Readonly<Record<AlertFeed, StoredFeed>>;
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

export function decodeStoredSnapshot(value: unknown): StoredSnapshot | null {
  if (value === null || typeof value !== "object" || !("version" in value) || value.version !== 2
    || !("slot" in value) || typeof value.slot !== "number" || !Number.isSafeInteger(value.slot)
    || !("writtenAt" in value) || typeof value.writtenAt !== "number" || !Number.isSafeInteger(value.writtenAt)
    || !("feeds" in value) || value.feeds === null || typeof value.feeds !== "object"
    || !("nws" in value.feeds) || !isStoredFeed(value.feeds.nws)
    || !("ntwc" in value.feeds) || !isStoredFeed(value.feeds.ntwc)) return null;

  return {
    version: 2, slot: value.slot, writtenAt: value.writtenAt,
    feeds: { nws: value.feeds.nws, ntwc: value.feeds.ntwc },
  };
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
  zones: ReadonlySet<string>,
): StoredFeed {
  const lastHeardAt = poll.complete ? new Date(now).toISOString() : previous.lastHeardAt;
  const expiresAt = poll.complete ? new Date(now + freshnessMs).toISOString() : previous.expiresAt;
  const status = poll.complete ? "ok" : lastHeardAt === null ? "failed" : "stale";
  const incoming = poll.alerts.filter((alert) => alert.scope === "Public" && Date.parse(alert.sent) <= now
    && (alert.status === "Actual" || alert.status === "Exercise" || alert.status === "Test"));
  // An NWS listing is authoritative for presence only when every feature parsed.
  // NTWC supplies one bulletin. Earlier unrelated bulletins need their own expiry to remain current.
  const relevant = incoming.map((alert) => filterAlertArea(alert, feed, zones));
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
  kv: AlertKv, key: string, options: AlertPollerOptions, scheduledTime: number, clock: () => number,
): Promise<void> {
  const slot = Math.floor(scheduledTime / intervalMs);
  const raw = await kv.get(key);
  let previous: StoredSnapshot | null = null;
  if (raw) {
    try {
      previous = decodeStoredSnapshot(JSON.parse(raw));
    } catch {
      // The next successful write replaces damaged storage.
    }
  }
  if (previous && previous.slot >= slot) return;

  const [nws, ntwc] = await Promise.all(feedIds.map((feed) => fetchAlerts(feed, options.fetch)));
  if (!nws.complete || !ntwc.complete) safeLog({ route: "scheduled", error: "poll" });
  const now = clock();
  if (previous && now < previous.writtenAt) return;

  const zones = new Set((options.seasideZones ?? ["ORZ101", "ORC007"]).map((zone) => zone.trim().toUpperCase()));
  const feeds = {
    nws: updateFeed("nws", previous?.feeds.nws ?? unheard, nws, now, zones),
    ntwc: updateFeed("ntwc", previous?.feeds.ntwc ?? unheard, ntwc, now, zones),
  };
  const changed = !previous || feedIds.some((id) => previous.feeds[id].status !== feeds[id].status
    || JSON.stringify(previous.feeds[id].messages) !== JSON.stringify(feeds[id].messages));
  const heartbeat = previous && (nws.complete || ntwc.complete) && now - previous.writtenAt >= heartbeatMs;
  if (changed || heartbeat) {
    const snapshot: StoredSnapshot = { version: 2, slot, writtenAt: now, feeds };
    await kv.put(key, JSON.stringify(snapshot));
  }
}

export function snapshotView(snapshot: StoredSnapshot | null, now: number, marker: string | null = null) {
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
  const times = [feeds.nws.lastHeardAt, feeds.ntwc.lastHeardAt, marker];
  const lastHeardAt = times.filter((value) => eventTime(value) <= now && value !== null)
    .sort((a, b) => eventTime(b) - eventTime(a))[0] ?? null;
  const expiresAt = transitions.length ? new Date(Math.min(...transitions)).toISOString() : null;
  if (alerts.length === 0) return { status: "no-data", lastHeardAt, expiresAt, feeds, guidance: followOfficials };
  const guidance = !alerts.some((alert) => alert.isLive) || feedIds.some((id) => feeds[id].status !== "ok")
    ? followOfficials : undefined;
  return { status: "ok", lastHeardAt, expiresAt, feeds, alerts, guidance };
}

/**
 * Regional alert snapshot: the poller that folds each feed into the current
 * set of active alerts per region, and the read view the app downloads.
 *
 * Storage design: all regions share one KV value ("alerts:snapshot") so a poll
 * costs at most one write. Writes happen only when something changed, or as a
 * heartbeat at most every 15 minutes, to stay under the KV free tier's daily
 * write cap (the two-minute cron gives at most 720 writes a day). Freshness
 * rules and their reasoning are in docs/ARCHITECTURE.md "Local Worker".
 *
 * Terms: a "control" is an Update or Cancel message. Its `references` say which
 * earlier messages it replaces. Controls are kept (without their text) so an
 * old message seen again later is still suppressed.
 */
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
// Minimum time since the last write before an unchanged region gets a heartbeat write
// after a successful poll (about 16 minutes in practice on the 2-minute cron).
const heartbeatMs = 15 * 60_000;
// Cron interval; also the "slot" size used to skip a tick that was already processed.
const intervalMs = 2 * 60_000;
// Allow the next cron after the heartbeat threshold and one late/missed tick.
const freshnessMs = heartbeatMs + 2 * intervalMs;
// Size budget (256 Ki UTF-16 code units) for retained control history per feed,
// so the shared KV value cannot grow without limit.
const controlHistoryChars = 262_144;

/** Health of one feed: ok, failed (never succeeded), or stale (last success too old or latest poll failed). */
export interface SnapshotFeedState {
  readonly status: "ok" | "failed" | "stale";
  readonly lastHeardAt: string | null;
  readonly expiresAt: string | null;
}

/**
 * An alert as served to the app, with its source and a display label. Drills
 * and tests are marked `practice` so the app can label them and never treat
 * them as live.
 */
export interface SnapshotAlert extends CapAlert {
  readonly source: AlertFeed;
  readonly sourceLabel: typeof sourceLabels[AlertFeed];
  readonly issuedAt: string;
  readonly practice: boolean;
}

/**
 * EvacUp's own wording, kept in a separate labeled field so it is never mixed
 * into the official alert text. Used whenever data is missing, degraded, or practice-only.
 */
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

/** One region's stored state, tagged with the config string it was computed under. */
interface StoredRegion {
  readonly configuration: string;
  readonly writtenAt: number;
  readonly feeds: Readonly<Record<AlertFeed, StoredFeed>>;
}

/** The shared KV value: format version, cron slot of the last write, write time, and per-region state. */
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

/** ISO 8601 timestamp with offset and a real calendar date (same rule as the core's isTimestamp). */
export function validTime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(value.slice(0, 10) + "T00:00:00Z");
  return date.getUTCMonth() + 1 === Number(match[2]) && date.getUTCDate() === Number(match[3]);
}

/** Shape check for a feed read back from KV; anything unexpected is treated as no stored data. */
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

/** JSON-decodes a stored value; corrupt or missing data becomes null instead of an exception. */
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

/**
 * Extracts one region's stored state, but only if it was computed under the
 * current region config; after a config change the old data is ignored.
 */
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

/** Epoch milliseconds, with null meaning "never" (-Infinity) so comparisons stay simple. */
function eventTime(value: string | null): number {
  return value === null ? -Infinity : Date.parse(value);
}

/**
 * When an info block stops applying: its own expiry, or, if the agency gave
 * none, the feed's freshness deadline (it stays only while the feed is current).
 */
function infoExpiry(info: CapInfo, freshnessDeadline: number): number {
  return info.expires ? Date.parse(info.expires) : freshnessDeadline;
}

/** The Updates and Cancels among `messages`, stripped of their info text, kept only for their references. */
function referenceControls(messages: readonly CapAlert[]): CapAlert[] {
  return deduplicateAlerts(messages.filter((alert) =>
    (alert.msgType === "Cancel" || alert.msgType === "Update") && alert.references.length > 0,
  )).map((alert) => ({ ...alert, info: [] }));
}

/**
 * Keeps the newest controls that fit the size budget. A control too big for
 * the remaining budget is skipped, but smaller older ones may still fit.
 */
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

/** Deterministic storage order: send time, then ID, then content hash. */
function messageOrder(a: CapAlert, b: CapAlert): number {
  return Date.parse(a.sent) - Date.parse(b.sent) || a.id.localeCompare(b.id)
    || a.contentHash.localeCompare(b.contentHash);
}

/**
 * Computes a feed's new stored state after one poll.
 *
 * - A complete poll refreshes `lastHeardAt` and the freshness deadline; a
 *   failed one keeps the old values, so the feed becomes "failed" (if never
 *   heard) or "stale".
 * - Only public messages with status Actual, Exercise or Test, already sent,
 *   are considered, and each is trimmed to the info blocks for this region.
 * - Messages not in this poll are carried forward unless the poll was a
 *   complete NWS listing (which is authoritative: absent means ended). After a
 *   complete poll, carried messages keep only info blocks with their own
 *   expiry; without a successful poll, info blocks not yet expired (by the
 *   existing deadline) are kept.
 * - Past controls are replayed as Cancels so they suppress what they replaced
 *   without reviving the replaced text.
 */
function updateFeed(
  feed: AlertFeed, previous: StoredFeed, poll: Awaited<ReturnType<typeof fetchAlerts>>, now: number,
  region: AlertRegion,
): StoredFeed {
  const lastHeardAt = poll.complete ? new Date(now).toISOString() : previous.lastHeardAt;
  const expiresAt = poll.complete ? new Date(now + freshnessMs).toISOString() : previous.expiresAt;
  // "failed" only until the first success; after that a failure means "stale".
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

/**
 * One cron tick: fetch every feed once (regions sharing a URL share the
 * download), update each region's feeds, and write the shared snapshot only if
 * something changed or a heartbeat is due.
 *
 * Guards: a tick whose slot was already written is skipped (duplicate or
 * overlapping cron runs), and a clock earlier than the last write aborts the
 * write so time never appears to run backward in stored data.
 */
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
    // Unchanged regions keep their previous stored object (and write time) unless a
    // heartbeat is due, which records that the feed was heard recently.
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

/**
 * Builds the response for one region at time `now`.
 *
 * - A feed whose deadline passed reads as stale even if the last poll was ok.
 * - Expired info blocks are dropped; alerts with none left disappear.
 * - `expiresAt` is the next moment the answer would change (the soonest
 *   expiry or feed deadline), so the app knows when to refresh.
 * - With no alerts: "no-data" plus follow-officials guidance (silence from a
 *   healthy feed is still reported, via the feed states).
 * - Follow-officials guidance is also added when any feed is degraded or every
 *   alert is a practice message.
 */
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

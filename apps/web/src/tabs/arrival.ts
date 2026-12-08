import { browserStore, readJson, type KeyValueStore } from "../adapter/storage";
import type { AlertKind } from "./alertState";

/**
 * Arrival state after "I've arrived" (Designer: stored as {pointId, warningId}).
 * Extra display fields (point name, hazard flag, alert kind at arrival) stay on the device.
 */
export const ARRIVAL_KEY = "evacup.arrival.v1";

export interface ArrivalState {
  pointId: string;
  /** Id of the official alert active at arrival, or null when none was active. */
  warningId: string | null;
  pointName: string;
  inHazardZone: boolean;
  alertKind: AlertKind;
}

/** Read the saved arrival. Returns null when nothing valid is saved (a record missing its ID or name is rejected). */
export function loadArrival(store: KeyValueStore = browserStore()): ArrivalState | null {
  const raw = readJson(store, ARRIVAL_KEY);
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<ArrivalState>;
  if (typeof r.pointId !== "string" || typeof r.pointName !== "string") return null;
  return {
    pointId: r.pointId,
    warningId: typeof r.warningId === "string" ? r.warningId : null,
    pointName: r.pointName,
    inHazardZone: r.inHazardZone === true,
    alertKind: (r.alertKind as AlertKind) ?? "none-fresh",
  };
}

/** Save the arrival on this device (localStorage by default). */
export function saveArrival(state: ArrivalState, store: KeyValueStore = browserStore()): void {
  store.set(ARRIVAL_KEY, JSON.stringify(state));
}

/** Clear the saved arrival (an empty string is written; it reads back as no arrival). */
export function clearArrival(store: KeyValueStore = browserStore()): void {
  store.set(ARRIVAL_KEY, "");
}

/**
 * Home shows the arrival state while the arrival matches the current alert:
 * - alert active: same alert id (a new or updated message brings the takeover back)
 * - stale feed: keep the arrival state (stale never downgrades)
 * - no alert: only an arrival recorded with no alert (a Warning that ended clears it)
 */
export function arrivalApplies(arrival: ArrivalState | null, current: { kind: AlertKind; alertId: string | null }): boolean {
  if (!arrival) return false;
  if (current.kind === "none-stale") return true;
  if (current.kind === "none-fresh") return arrival.warningId === null;
  return arrival.warningId !== null && arrival.warningId === current.alertId;
}

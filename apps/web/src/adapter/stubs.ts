/**
 * Markers for M1 core work that has not landed.
 * The UI must not pretend these are live services.
 */

/** STUB: T5 alert poller and regional snapshot (NWS + NTWC) are not available. Bundled CAP fixtures are used. */
export const ALERT_POLLER_STUB = "STUB: alert poller / snapshot (T5) not connected; using bundled CAP fixtures.";

/** STUB: T3 pack builder and T4 signing have not produced a real signed Seaside pack. The M0 synthetic unsigned sample is used. */
export const PACK_BUILDER_STUB = "STUB: pack builder / signing (T3/T4) not connected; using unsigned synthetic seaside-sample.";

/** STUB: T2 relevance filter is not in core. UI enforces the §4.2 must-keep list for layer toggles. */
export const RELEVANCE_FILTER_STUB = "STUB: relevance filter (T2) not connected; UI enforces plan §4.2 must-keep layers.";

/** STUB: T6 live NWS hourly weather snapshot is not available. The weather strip is sample data. */
export const WEATHER_STUB = "STUB: NWS weather snapshot (T6) not connected; sample evacuation-relevant strip.";

/** STUB: flash-flood low-lying input and core advice (Sol on feature/m1-core) are not wired yet. */
export const FLASH_FLOOD_STUB = "STUB: flash-flood low-lying API not connected; using the signed rule answers (Yes / No / unknown).";

/** STUB: distant-tsunami timed warning as GO_NOW with an informational arrival window is not in this worktree's core yet. */
export const DISTANT_TSUNAMI_STUB = "STUB: distant-tsunami GO NOW / arrival-window rule not connected; showing the signed presentation.";

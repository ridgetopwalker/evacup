/**
 * Markers for M1 core work that has not landed.
 * The UI must not pretend these are live services.
 */

// Each constant below names one piece of planned core work that is not connected yet.
// coreAdapter.ts uses three of them, and two of those can appear on screen as plain
// "STUB: ..." text: PACK_BUILDER_STUB is the map-pack detail line for an unsigned pack
// (shown in screens/credits.ts), and ALERT_POLLER_STUB is added to the source paragraphs
// of the alert detail view in every case (no data, no alert, and an active alert).
// WEATHER_STUB is stored as the weather view's `stubNote`, which no screen reads.
// RELEVANCE_FILTER_STUB is not used anywhere in apps/web/src.
/** STUB: T5 alert poller and regional snapshot (NWS + NTWC) are not available. Bundled CAP fixtures are used. */
export const ALERT_POLLER_STUB = "STUB: alert poller / snapshot (T5) not connected; using bundled CAP fixtures.";

/** STUB: T3 pack builder and T4 signing are not connected in the UI; the bundled unsigned sample pack is used. */
export const PACK_BUILDER_STUB = "STUB: pack builder / signing (T3/T4) not connected; using the unsigned bundled sample pack.";

/** STUB: T2 relevance filter is not in core. UI enforces the §4.2 must-keep list for layer toggles. */
export const RELEVANCE_FILTER_STUB = "STUB: relevance filter (T2) not connected; UI enforces plan §4.2 must-keep layers.";

/** STUB: T6 live NWS hourly weather snapshot is not available. The weather strip is sample data. */
export const WEATHER_STUB = "STUB: NWS weather snapshot (T6) not connected; sample evacuation-relevant strip.";

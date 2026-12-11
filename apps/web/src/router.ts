import type { LowLyingState, ScenarioId } from "./adapter/types";
import { testToolsEnabled } from "./testing/testBuild";

export type RouteName =
  | "area"
  | "areas"
  | "home"
  | "go"
  | "go-now"
  | "nav"
  | "stay"
  | "alert"
  | "practice"
  | "points"
  | "maps"
  | "no-data"
  | "credits"
  | "about"
  | "licences"
  | "layers"
  | "choose"
  | "settings"
  | "flood"
  | "distant"
  | "map"
  | "more"
  | "start"
  | "details"
  | "not-found";

export interface ParsedRoute {
  name: RouteName;
  scenario: ScenarioId;
  practice: boolean;
  frame: boolean;
  desktop: boolean;
  /** Screen the About Back button should return to. */
  from?: RouteName;
  /** Flash-flood low-lying answer, when present. */
  lowLying?: LowLyingState;
  /** True when the flood question was dismissed without a Yes/No answer. */
  dismissFloodAsk?: boolean;
  /** True when #/flood should use a GPS location (core pack assessment). */
  gps?: boolean;
  /** Optional synthetic GPS flood-pack fixture, for review and tests only. */
  floodDemo?: "low-lying" | "not-low-lying";
  /** Map screen: evacuation point id to focus (opened from a Points row). */
  focus?: string;
  /** Screenshot / review helper: show the Stop directions confirm on Details. */
  confirmStop?: boolean;
}

const NAMES: RouteName[] = [
  "area",
  "areas",
  "home",
  "go",
  "go-now",
  "nav",
  "stay",
  "alert",
  "practice",
  "points",
  "maps",
  "no-data",
  "credits",
  "about",
  "licences",
  "layers",
  "choose",
  "settings",
  "flood",
  "distant",
  "map",
  "more",
  "start",
  "details",
];

function asScenario(value: string | null, fallback: ScenarioId): ScenarioId {
  if (value === "safe" || value === "stay" || value === "go" || value === "go-now" || value === "no-data" || value === "flash-flood" || value === "distant") {
    return value;
  }
  return fallback;
}

/** Hash routing: "#/go-now?practice=1". Query flags in the page search also apply (screenshot mode). */
export function parseRoute(hash: string, search = ""): ParsedRoute {
  const h = hash.replace(/^#\/?/, "");
  const [pathPart, hashQuery = ""] = h.split("?");
  let name = (pathPart || "home") as RouteName;
  const q = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(hashQuery)) q.set(k, v);
  const testBuild = testToolsEnabled();
  const fallback: ScenarioId =
    name === "go" ? "go" : name === "stay" ? "stay" : name === "flood" ? "flash-flood" : name === "distant" ? "distant" : name === "no-data"
      ? "no-data"
      : ["nav", "about", "credits", "settings"].includes(name)
        ? "go-now"
        : "safe";
  const scenario = testBuild && name !== "no-data" && name !== "flood" && name !== "distant"
    ? asScenario(q.get("scenario"), fallback) : fallback;
  const floodDemo = q.get("demo");
  if (name === "credits") name = "about";
  return {
    name: NAMES.includes(name) ? name : "not-found",
    scenario: testBuild ? scenario : "safe",
    practice: q.get("practice") === "1",
    frame: q.get("frame") === "1",
    desktop: q.get("desktop") === "1",
    from: asFrom(q.get("from")),
    lowLying: asLowLying(q.get("lowLying")),
    dismissFloodAsk: q.get("dismiss") === "1",
    gps: q.get("gps") === "1",
    floodDemo: testBuild && (floodDemo === "not-low-lying" || floodDemo === "low-lying") ? floodDemo : undefined,
    confirmStop: q.get("confirm") === "stop",
    focus: q.get("focus") || undefined,
  };
}

function asLowLying(value: string | null): LowLyingState | undefined {
  if (value === "yes" || value === "true" || value === "1") return true;
  if (value === "no" || value === "false" || value === "0") return false;
  if (value === "unknown") return "unknown";
  return undefined;
}

const CREDITS_FROM: RouteName[] = [
  "area",
  "areas",
  "settings",
  "start",
  "details",
  "home",
  "go",
  "go-now",
  "nav",
  "stay",
  "alert",
  "practice",
  "points",
  "maps",
  "no-data",
  "flood",
  "distant",
  "map",
  "more",
];

function asFrom(value: string | null): RouteName | undefined {
  return CREDITS_FROM.includes(value as RouteName) ? (value as RouteName) : undefined;
}

export type CreditFlags = {
  practice?: boolean;
  scenario?: ScenarioId;
  desktop?: boolean;
  lowLying?: LowLyingState;
  dismissFloodAsk?: boolean;
};

function queryFromRoute(route: Pick<ParsedRoute, "practice" | "frame" | "desktop" | "scenario" | "lowLying" | "dismissFloodAsk">, includeScenario: boolean, from?: RouteName): string {
  const q = new URLSearchParams();
  if (testToolsEnabled() && includeScenario && route.scenario) q.set("scenario", route.scenario);
  if (route.practice) q.set("practice", "1");
  if (route.frame) q.set("frame", "1");
  if (route.desktop) q.set("desktop", "1");
  if (from === "flood") {
    if (route.lowLying === true) q.set("lowLying", "yes");
    else if (route.lowLying === false) q.set("lowLying", "no");
    else if (route.lowLying === "unknown") q.set("lowLying", "unknown");
    if (route.dismissFloodAsk) q.set("dismiss", "1");
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** About screen Back target. Unknown or missing `from` returns to Home. */
export function aboutBackHref(route: ParsedRoute): string {
  const from = route.from ?? "home";
  const includeScenario = from === "nav" || from === "alert" || from === "go" || from === "go-now" || from === "stay" || from === "flood" || from === "distant";
  return `#/${from}${queryFromRoute(route, includeScenario, from)}`;
}

/** In-app About link that records the caller screen so Back can return there. */
export function aboutHref(from: RouteName, extras?: CreditFlags): string {
  const q = new URLSearchParams();
  q.set("from", from);
  if (testToolsEnabled() && extras?.scenario) q.set("scenario", extras.scenario);
  if (extras?.practice) q.set("practice", "1");
  if (extras?.desktop) q.set("desktop", "1");
  if (extras?.lowLying === true) q.set("lowLying", "yes");
  else if (extras?.lowLying === false) q.set("lowLying", "no");
  else if (extras?.lowLying === "unknown") q.set("lowLying", "unknown");
  if (extras?.dismissFloodAsk) q.set("dismiss", "1");
  return `#/about?${q.toString()}`;
}

/** @deprecated Use aboutBackHref. Kept so existing imports keep working. */
export const creditsBackHref = aboutBackHref;

/** @deprecated Use aboutHref. Kept so existing imports keep working. */
export const creditsHref = aboutHref;

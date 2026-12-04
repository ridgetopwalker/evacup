import type { ScenarioId } from "./adapter/types";

export type RouteName =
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
  | "not-found";

export interface ParsedRoute {
  name: RouteName;
  scenario: ScenarioId;
  practice: boolean;
  frame: boolean;
  desktop: boolean;
  /** Screen the credits Back button should return to. */
  from?: RouteName;
}

const NAMES: RouteName[] = [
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
];

function asScenario(value: string | null, fallback: ScenarioId): ScenarioId {
  if (value === "safe" || value === "stay" || value === "go" || value === "go-now" || value === "no-data") {
    return value;
  }
  return fallback;
}

/** Hash routing: "#/go-now?practice=1". Query flags in the page search also apply (screenshot mode). */
export function parseRoute(hash: string, search = ""): ParsedRoute {
  const h = hash.replace(/^#\/?/, "");
  const [pathPart, hashQuery = ""] = h.split("?");
  const name = (pathPart || "home") as RouteName;
  const q = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(hashQuery)) q.set(k, v);
  const fallback: ScenarioId =
    name === "go" ? "go" : name === "stay" ? "stay" : name === "no-data" || name === "home" ? (name === "home" ? "safe" : "no-data") : "go-now";
  const scenario = asScenario(q.get("scenario"), name === "no-data" ? "no-data" : fallback);
  return {
    name: NAMES.includes(name) ? name : "not-found",
    scenario: name === "no-data" ? "no-data" : scenario,
    practice: q.get("practice") === "1",
    frame: q.get("frame") === "1",
    desktop: q.get("desktop") === "1",
    from: asFrom(q.get("from")),
  };
}

const CREDITS_FROM: RouteName[] = [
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
];

function asFrom(value: string | null): RouteName | undefined {
  return CREDITS_FROM.includes(value as RouteName) ? (value as RouteName) : undefined;
}

function queryFromRoute(route: Pick<ParsedRoute, "practice" | "frame" | "desktop" | "scenario">, includeScenario: boolean): string {
  const q = new URLSearchParams();
  if (includeScenario && route.scenario) q.set("scenario", route.scenario);
  if (route.practice) q.set("practice", "1");
  if (route.frame) q.set("frame", "1");
  if (route.desktop) q.set("desktop", "1");
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Credits screen Back target. Unknown or missing `from` returns to Offline maps. */
export function creditsBackHref(route: ParsedRoute): string {
  const from = route.from ?? "maps";
  const includeScenario = from === "nav" || from === "alert" || from === "go" || from === "go-now" || from === "stay";
  return `#/${from}${queryFromRoute(route, includeScenario)}`;
}

/** In-app credits link that records the caller screen so Back can return there. */
export function creditsHref(from: RouteName, extras?: { practice?: boolean; scenario?: ScenarioId; desktop?: boolean }): string {
  const q = new URLSearchParams();
  q.set("from", from);
  if (extras?.scenario) q.set("scenario", extras.scenario);
  if (extras?.practice) q.set("practice", "1");
  if (extras?.desktop) q.set("desktop", "1");
  return `#/credits?${q.toString()}`;
}

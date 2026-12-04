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
  };
}

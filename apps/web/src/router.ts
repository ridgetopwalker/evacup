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
  | "not-found";

export interface ParsedRoute {
  name: RouteName;
  scenario: ScenarioId;
  practice: boolean;
  frame: boolean;
  desktop: boolean;
}

const NAMES: RouteName[] = ["home", "go", "go-now", "nav", "stay", "alert", "practice", "points", "maps"];

/** Hash routing: "#/go-now?practice=1". Query flags in the page search also apply (screenshot mode). */
export function parseRoute(hash: string, search = ""): ParsedRoute {
  const h = hash.replace(/^#\/?/, "");
  const [pathPart, hashQuery = ""] = h.split("?");
  const name = (pathPart || "home") as RouteName;
  const q = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(hashQuery)) q.set(k, v);
  const scen = q.get("scenario");
  const scenario: ScenarioId =
    scen === "go" || scen === "go-now" || scen === "stay" ? scen : name === "go" ? "go" : "go-now";
  return {
    name: NAMES.includes(name) ? name : "not-found",
    scenario,
    practice: q.get("practice") === "1",
    frame: q.get("frame") === "1",
    desktop: q.get("desktop") === "1",
  };
}

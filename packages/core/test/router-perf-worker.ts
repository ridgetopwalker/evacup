import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { createRouter } from "../src/index.js";
import type { MultiPolygon, RoutingGraph, SafePoint, ZoneSet } from "../src/index.js";

const read = (name: string) => JSON.parse(readFileSync(join(workerData, name), "utf8"));
const graph: RoutingGraph = read("graph.json");
const { zones }: ZoneSet = read("zones.json");
const { safePoints }: { safePoints: readonly SafePoint[] } = read("safe-points.json");
const hazardZone: MultiPolygon = {
  type: "MultiPolygon",
  coordinates: zones.flatMap(({ geometry }) =>
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates),
};

const started = performance.now();
const router = createRouter(graph, safePoints, { hazardZone });
const built = performance.now();
const route = router.route({ start: [-123.9237927, 45.985653], mode: "walk" });
const routed = performance.now();
const reroute = route.status === "ok" ? router.reroute(route, {
  lon: route.coordinates[0][0], lat: route.coordinates[0][1], accuracyM: 5,
}, { mode: "walk" }) : undefined;

parentPort!.postMessage({
  route, reroute, buildMs: built - started, routeMs: routed - built, totalMs: routed - started,
  rerouteMs: performance.now() - routed,
});

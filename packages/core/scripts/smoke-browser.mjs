// Post-build smoke test: imports the bundled browser build (dist/browser.js)
// rather than the TypeScript sources, so bundling mistakes (missing JSON,
// Node-only APIs) are caught. Quick checks across the main modules; the full suites live in test/.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  bundledRegions, checkSafetyInvariants, createRouteProgressTracker, createRouter, evaluateRules,
  loadTrustedPackKeys, nameArea, parseAreaNames, parseCapXml, parseRegionRegistry, pointInPolygon,
  resolvePointSourceProfile, rulesV1, SOURCE_PROFILES, usStateName,
} from "../dist/browser.js";

const polygon = {
  type: "Polygon",
  coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]],
};
assert.equal(pointInPolygon([0.005, 0.005], polygon), true);
assert.equal(pointInPolygon([0.02, 0.02], polygon), false);

const areaNames = parseAreaNames({
  schemaVersion: 1,
  source: { id: "test", gazetteer: "Test places", counties: "Test counties", attribution: "EvacUp test" },
  radiusMi: 15,
  places: [],
  counties: [{ geoid: "41001", name: "Test County", state: "Oregon", geometry: polygon }],
});
assert.equal(nameArea([0.005, 0.005], areaNames, "Test region").display, "Test County, Oregon");
assert.equal(nameArea([0.02, 0.02], areaNames, "Test region").display, "Test region");

const capXml = readFileSync(new URL("../../../fixtures/cap/watch.xml", import.meta.url), "utf8");
const parsed = parseCapXml(capXml);
assert.equal(parsed.ok, true);
assert.equal(parsed.alert.id, "synthetic-watch");

const decision = evaluateRules(rulesV1, {
  hazard: "tsunami",
  zoneStatus: "unknown",
  officialOrderPresent: false,
  feltStrongShaking: false,
  dataFreshness: { alerts: "missing", pack: "missing" },
  alerts: [],
});
assert.equal(decision.action, "NO_DATA");
assert.equal(decision.mode, null);

const router = createRouter({ nodes: [], edges: [] }, []);
assert.deepEqual(router.route({ start: [0, 0], mode: "walk" }), { status: "unreachable" });

const destination = [0, 0.001];
const navigator = createRouter({
  nodes: [{ id: "a", coordinates: [0, 0], elevationM: 0 }, { id: "b", coordinates: destination, elevationM: 0 }],
  edges: [{ id: "ab", from: "a", to: "b", lengthM: 110, modes: ["walk"], flags: [] }],
}, [{ id: "safe", nodeId: "b", coordinates: destination, sourceId: "test", kind: "assembly-area" }]);
const route = navigator.route({ start: [0, 0], mode: "walk" });
assert.equal(route.status, "ok");
const tracker = createRouteProgressTracker(route);
assert.equal(tracker.update({ lat: 0, lon: 0, accuracyM: 3 }).distanceToNextManeuverM, 110);
const arrivalFix = { lat: destination[1], lon: destination[0], accuracyM: 3 };
assert.equal(tracker.update(arrivalFix).arrived, true);
assert.equal(navigator.reroute(route, arrivalFix, { mode: "walk" }).targetSafePointId, "safe");

const safetyVectors = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/safety.v1.json", import.meta.url), "utf8"));
assert.ok(safetyVectors.cases.length > 0);
for (const { id, input, expected } of safetyVectors.cases) {
  const { ok, failures } = checkSafetyInvariants(input);
  assert.deepEqual({ ok, failureCodes: failures.map(({ code }) => code) }, expected, id);
}

const trustedKeys = await loadTrustedPackKeys();
assert.equal(trustedKeys.get("evacup-pack-b77d1125a099")?.type, "public");

assert.ok(bundledRegions.length >= 1);
assert.deepEqual(parseRegionRegistry(bundledRegions), bundledRegions);
assert.equal(usStateName("CA"), "California");
assert.equal(SOURCE_PROFILES["wadnr-wa"].zoneSemantics, "modeled-inundation");
assert.equal(resolvePointSourceProfile({ id: "unknown-1", sourceId: "unknown" }), undefined);

console.log("Browser bundle smoke OK (geometry, area names, CAP, rules, routing, navigation progress, safety, pack trust, regions)");

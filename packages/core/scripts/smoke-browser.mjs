import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRouter, evaluateRules, parseCapXml, pointInPolygon, rulesV1 } from "../dist/browser.js";

const polygon = {
  type: "Polygon",
  coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]],
};
assert.equal(pointInPolygon([0.005, 0.005], polygon), true);
assert.equal(pointInPolygon([0.02, 0.02], polygon), false);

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

console.log("Browser bundle smoke OK (geometry, CAP, rules, routing)");

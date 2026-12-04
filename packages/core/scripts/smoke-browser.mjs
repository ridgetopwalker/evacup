import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkSafetyInvariants, createRouter, evaluateRules, loadTrustedPackKeys, parseCapXml, pointInPolygon, rulesV1,
} from "../dist/browser.js";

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

const safetyVectors = JSON.parse(readFileSync(new URL("../../../fixtures/vectors/safety.v1.json", import.meta.url), "utf8"));
assert.ok(safetyVectors.cases.length > 0);
for (const { id, input, expected } of safetyVectors.cases) {
  const { ok, failures } = checkSafetyInvariants(input);
  assert.deepEqual({ ok, failureCodes: failures.map(({ code }) => code) }, expected, id);
}

const trustedKeys = await loadTrustedPackKeys();
assert.equal(trustedKeys.get("evacup-pack-b77d1125a099")?.type, "public");

console.log("Browser bundle smoke OK (geometry, CAP, rules, routing, safety, pack trust)");

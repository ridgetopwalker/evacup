import { describe, expect, it } from "vitest";
import { deduplicateAlerts, getActiveAlerts, parseCapXml, parseNwsAlert, parseNwsAlertCollection } from "../src/index.js";
import { fixtureAlert, fixtureText } from "./fixtures.js";

const afterWarning = "2026-01-02T03:15:00Z";
const afterUpdate = "2026-01-02T03:30:00Z";
const afterCancel = "2026-01-02T05:00:00Z";

describe("CAP", () => {
  it("deduplicates equal content and retains a changed message with the same identifier", () => {
    const warning = fixtureAlert("warning");
    const changed = parseCapXml(fixtureText("cap/warning.xml").replace("drill", "new drill"));
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.alert.id).toBe(warning.id);
    expect(changed.alert.contentHash).not.toBe(warning.contentHash);
    expect(deduplicateAlerts([warning, fixtureAlert("warning"), changed.alert])).toEqual([warning, changed.alert]);
  });

  it("keeps hashes stable across XML whitespace, namespace prefixes and entity spelling", () => {
    const xml = fixtureText("cap/warning.xml");
    const result = parseCapXml(xml.replaceAll("cap:", "").replace("&amp;", "&#x26;").replaceAll("\n", "\r\n"));
    expect(result).toEqual({ ok: true, alert: fixtureAlert("warning") });
  });

  it("accepts CAP and undeclared namespaces while rejecting foreign alert roots", () => {
    const cap = "urn:oasis:names:tc:emergency:cap:1.2";
    const xml = fixtureText("cap/warning.xml");
    expect(parseCapXml(xml.replace(` xmlns:cap="${cap}"`, ""))).toEqual(parseCapXml(xml));
    const defaultNamespace = xml.replace(/(<\/?)(cap:)/g, "$1").replace("xmlns:cap=", "xmlns=");
    expect(parseCapXml(defaultNamespace)).toEqual(parseCapXml(xml));
    for (const document of [xml, defaultNamespace]) {
      expect(parseCapXml(document.replace(cap, "urn:example:other")))
        .toMatchObject({ ok: false, errors: [{ path: "alert" }] });
    }
    const foreignField = xml.replace("</cap:alert>", '<other:info xmlns:other="urn:example:other"/></cap:alert>');
    expect(parseCapXml(foreignField)).toEqual(parseCapXml(xml));
  });

  it("folds an out-of-order update by exact reference", () => {
    const warning = fixtureAlert("warning");
    const update = fixtureAlert("update");
    const other = { ...warning, sender: "other@example.invalid", contentHash: "other" };
    expect(getActiveAlerts([update, warning, update, other], afterUpdate)).toEqual([other, update]);
    expect(getActiveAlerts([update, warning], afterWarning)).toEqual([warning]);
  });

  it("folds multi-reference cancels without reviving messages from an earlier replay", () => {
    const warning = fixtureAlert("warning");
    const watch = fixtureAlert("watch");
    const cancel = fixtureAlert("cancel");
    expect(getActiveAlerts([cancel, warning, watch, warning], afterCancel)).toEqual([]);
  });

  it("keeps an already-issued update when a later cancel references only its predecessor", () => {
    const update = fixtureAlert("update");
    expect(getActiveAlerts([fixtureAlert("cancel"), update, fixtureAlert("warning")], afterCancel)).toEqual([update]);
  });

  it("isolates Test and Exercise cancellation from Actual alerts", () => {
    const warning = fixtureAlert("warning");
    const exercise = { ...warning, status: "Exercise", isLive: false, contentHash: "exercise" } as const;
    const cancel = { ...fixtureAlert("cancel"), status: "Exercise", isLive: false } as const;
    expect(getActiveAlerts([exercise, cancel, warning], afterCancel)).toEqual([warning]);
  });

  it("matches reference timestamps across offsets", () => {
    const cancel = fixtureAlert("cancel");
    const shifted = { ...cancel, references: [{ ...cancel.references[0], sent: "2026-01-01T19:04:05-08:00" }] };
    expect(getActiveAlerts([shifted, fixtureAlert("warning")], afterCancel)).toEqual([]);
  });

  it("drops expired info blocks and drops alerts once every block expires", () => {
    const time = "2026-01-02T07:04:05Z";
    expect(getActiveAlerts([fixtureAlert("watch")], time)).toEqual([]);
    const active = getActiveAlerts([fixtureAlert("warning")], time);
    expect(active[0].info.map(({ language }) => language)).toEqual(["es-US"]);
  });

  it("drops Alerts and Updates with empty info while applying update references", () => {
    const warning = fixtureAlert("warning");
    const update = { ...fixtureAlert("update"), info: [] };
    expect(getActiveAlerts([{ ...warning, info: [] }], afterWarning)).toEqual([]);
    expect(getActiveAlerts([warning, update], afterUpdate)).toEqual([]);
  });

  it("rejects DTDs and unresolved entities without throwing", () => {
    const xml = fixtureText("cap/watch.xml");
    expect(parseCapXml("<!DOCTYPE alert [<!ENTITY external SYSTEM 'file:///example'>]>" + xml).ok).toBe(false);
    expect(parseCapXml(xml.replace("SYNTHETIC watch", "&external;")).ok).toBe(false);
  });

  it("rejects bad dates, incomplete triples and out-of-range coordinates", () => {
    expect(parseCapXml(fixtureText("cap/watch.xml").replace("01-02T", "02-30T")).ok).toBe(false);
    expect(parseCapXml(fixtureText("cap/cancel.xml").replace("synthetic-warning,", "")).ok).toBe(false);
    expect(parseCapXml(fixtureText("cap/warning.xml").replace("45.98,-123.96", "95.98,-123.96")).ok).toBe(false);
  });

  it("reports a circle with a missing radius", () => {
    const xml = fixtureText("cap/warning.xml").replace("46.0,-124.0 3.5", "46.0,-124.0");
    expect(parseCapXml(xml)).toMatchObject({ ok: false, errors: [{ path: "area.circle" }] });
  });

  it("limits the original XML input length and permits a configurable boundary", () => {
    const xml = fixtureText("cap/watch.xml");
    const expected = { ok: false, errors: [{ message: "XML input length limit exceeded" }] };
    expect(parseCapXml(xml.padEnd(1_048_577))).toEqual(expected);
    expect(parseCapXml(xml, { maxInputChars: xml.length - 1 })).toEqual(expected);
    expect(parseCapXml(xml, { maxInputChars: xml.length }).ok).toBe(true);
  });

  it("counts self-closing elements and the root toward the XML element limit", () => {
    const xml = fixtureText("cap/watch.xml");
    const withExtras = xml.replace("</alert>", "<extra/>".repeat(50_000) + "</alert>");
    const expected = { ok: false, errors: [{ message: "XML element count limit exceeded" }] };
    expect(parseCapXml(withExtras)).toEqual(expected);
    const elements = xml.match(/<[a-z]/g)!.length;
    expect(parseCapXml(xml, { maxElements: elements - 1 })).toEqual(expected);
    expect(parseCapXml(xml, { maxElements: elements }).ok).toBe(true);
  });

  it("counts a self-closing leaf toward XML nesting depth and permits a higher override", () => {
    const xml = fixtureText("cap/watch.xml");
    const nested = xml.replace("</alert>", "<extra>".repeat(63) + "<leaf/>" + "</extra>".repeat(63) + "</alert>");
    expect(parseCapXml(nested)).toEqual({ ok: false, errors: [{ message: "XML nesting depth limit exceeded" }] });
    expect(parseCapXml(nested, { maxDepth: 65 }).ok).toBe(true);
  });

  it("reports malformed collection entries while returning valid features", () => {
    const collection = JSON.parse(fixtureText("cap/nws-alerts.geojson"));
    collection.features.push(null);
    expect(parseNwsAlertCollection(collection).map((result) => result.ok)).toEqual([true, true, false]);
    expect(parseNwsAlertCollection(null)).toMatchObject([{ ok: false }]);
    expect(parseNwsAlert(collection)).toMatchObject({ ok: false });
  });

  it("rejects an oversized NWS collection as a whole and permits a feature limit override", () => {
    const collection = JSON.parse(fixtureText("cap/nws-alerts.geojson"));
    const oversized = { ...collection, features: Array(1_001) };
    const expected = [{ ok: false, errors: [{ path: "features", message: "NWS feature count limit exceeded" }] }];
    expect(parseNwsAlertCollection(oversized)).toEqual(expected);
    expect(parseNwsAlertCollection(collection, { maxFeatures: 1 })).toEqual(expected);
    expect(parseNwsAlertCollection(collection, { maxFeatures: 2 }).map(({ ok }) => ok)).toEqual([true, true]);
  });

  it("normalizes NWS geometry without hashing extra GeoJSON properties or key order", () => {
    const feature = JSON.parse(fixtureText("cap/nws-alerts.geojson")).features[0];
    const { type, coordinates } = feature.geometry;
    const changed = { ...feature, geometry: { coordinates, bbox: [-124, 45, -123, 46], type } };
    expect(parseNwsAlert(feature)).toMatchObject({ ok: true });
    expect(parseNwsAlert(changed)).toEqual(parseNwsAlert(feature));
  });
});

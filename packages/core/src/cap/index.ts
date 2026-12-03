import type { DeduplicateAlerts, GetActiveAlerts, ParseCapXml, ParseNwsAlert } from "../types.js";

export const parseCapXml: ParseCapXml = () => ({
  ok: false,
  errors: [{ message: "CAP XML parsing is not implemented" }],
});

export const parseNwsAlert: ParseNwsAlert = () => ({
  ok: false,
  errors: [{ message: "NWS alert parsing is not implemented" }],
});

export const deduplicateAlerts: DeduplicateAlerts = () => {
  throw new Error("Alert deduplication is not implemented");
};

export const getActiveAlerts: GetActiveAlerts = () => {
  throw new Error("Active alert processing is not implemented");
};

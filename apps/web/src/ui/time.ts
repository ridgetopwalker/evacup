// Both formatters always use Pacific time, whatever the device time zone is. An
// unparseable timestamp is returned as given instead of throwing.
/** Format an ISO timestamp as local Pacific time, e.g. "7:04 PM PT, Jan 1, 2026". */
export function formatPtAsOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod")} PT, ${get("month")} ${get("day")}, ${get("year")}`;
}

/** Format an ISO timestamp as a short Pacific time, e.g. "7:04 PM PT". */
export function formatPtHm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod")} PT`;
}

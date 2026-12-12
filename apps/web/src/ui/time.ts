function formatLocal(iso: string, includeDate: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    ...(includeDate ? { month: "short", day: "numeric", year: "numeric" } : {}),
  }).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const time = `${get("hour")}:${get("minute")} ${get("dayPeriod")} ${get("timeZoneName")}`;
  return includeDate ? `${time}, ${get("month")} ${get("day")}, ${get("year")}` : time;
}

/** Format an ISO timestamp with the device's local time, zone and date. */
export function formatLocalTimeAndDate(iso: string): string {
  return formatLocal(iso, true);
}

/** Format an ISO timestamp with the device's local time and zone. */
export function formatLocalTime(iso: string): string {
  return formatLocal(iso, false);
}

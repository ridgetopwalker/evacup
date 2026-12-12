import { expect, it, vi } from "vitest";
import { formatLocalTimeAndDate, formatLocalTime } from "../src/ui/time";

it.each([
  ["America/Los_Angeles", "7:04 PM PST", "Jan 1, 2026", "12:00 PM PDT"],
  ["America/New_York", "10:04 PM EST", "Jan 1, 2026", "3:00 PM EDT"],
])("uses the device time zone and seasonal abbreviation in %s", (zone, winter, date, summer) => {
  const DateTimeFormat = Intl.DateTimeFormat;
  const format = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, opts) {
    return new DateTimeFormat(locales, { timeZone: zone, ...opts });
  });
  try {
    expect(formatLocalTimeAndDate("2026-01-02T03:04:05Z")).toBe(`${winter}, ${date}`);
    expect(formatLocalTime("2026-01-02T03:04:05Z")).toBe(winter);
    expect(formatLocalTime("2026-07-01T19:00:00Z")).toBe(summer);
    expect(formatLocalTimeAndDate("invalid")).toBe("invalid");
    expect(formatLocalTime("invalid")).toBe("invalid");
  } finally {
    format.mockRestore();
  }
});

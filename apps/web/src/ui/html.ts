import { testToolsEnabled } from "../testing/testBuild";

// HTML special characters and the entities that replace them. Every string that comes from
// data (pack names, alert text, user-typed point names) goes through `esc` before it is
// placed into an HTML template string.
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/**
 * Escape `& < > " '` so the text is inert inside HTML text or a quoted attribute.
 * The app builds screens as HTML strings, so this is the main guard against injection.
 */
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] as string);
}
/** Escape and turn "\n" into <br>. */
export function escBr(s: string): string {
  return esc(s).replace(/\n/g, "<br>");
}

/** Hash routes and https only. javascript: and other schemes are rejected. */
export function safeHref(href: string | undefined): string | null {
  if (!href) return null;
  if (/^#\/[\w./?&=-]*$/.test(href) || /^https:\/\/[^\s]+$/.test(href)) return href;
  return null;
}

/**
 * Build the URL of a bundled static file (an image or font under public/). Vite's
 * `BASE_URL` is used so the app also works when it is served from a sub-path.
 */
export function asset(path: string): string {
  const base = import.meta.env.BASE_URL || "./";
  return `${base}${path.replace(/^\//, "")}`;
}

/** Hash-route link to the navigation screen for a scenario; adds `practice=1` in practice mode. */
export function navHref(scenario: "go" | "go-now", practice: boolean): string {
  const q = new URLSearchParams();
  if (testToolsEnabled()) q.set("scenario", scenario);
  if (practice) q.set("practice", "1");
  const query = q.toString();
  return query ? `#/nav?${query}` : "#/nav";
}

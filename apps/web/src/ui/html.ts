const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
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

export function asset(path: string): string {
  const base = import.meta.env.BASE_URL || "./";
  return `${base}${path.replace(/^\//, "")}`;
}

export function navHref(scenario: "go" | "go-now", practice: boolean): string {
  return `#/nav?scenario=${scenario}${practice ? "&practice=1" : ""}`;
}

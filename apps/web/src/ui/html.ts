const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] as string);
}
/** Escape and turn "\n" into <br>. */
export function escBr(s: string): string {
  return esc(s).replace(/\n/g, "<br>");
}

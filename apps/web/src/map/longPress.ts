import type { LngLat } from "../adapter/types";

/**
 * Long-press detection for the Map screen (touch, pen and mouse), plus the desktop right-click.
 *
 * Why this exists: Sean asked that a long press on the map open a small menu to set a custom
 * evacuation point. A press only counts when the finger or mouse button stays still (within a few
 * pixels) for about half a second. Any drag is a map pan, and a second finger means a pinch-zoom,
 * so both cancel the timer and the map behaves exactly as before.
 *
 * Everything stays on the device: the callback only receives screen pixels and map coordinates.
 */

export interface LongPressPoint {
  /** Pixels from the left edge of the listened element. */
  x: number;
  y: number;
  lngLat: LngLat;
}

export interface LongPressOptions {
  /** How long the press must be held, in milliseconds. */
  holdMs?: number;
  /** How far the pointer may wander before the press counts as a drag, in pixels. */
  moveTolerancePx?: number;
  /** Turn a pixel position on the element into map coordinates. */
  toLngLat: (x: number, y: number) => LngLat | undefined;
  onLongPress: (point: LongPressPoint) => void;
  /** Desktop right-click also opens the menu (a quick shortcut; touch never depends on it). */
  rightClickOpens?: boolean;
}

const INTERACTIVE = "button, a, input, select, textarea, label, [role='dialog'], [data-lp-ignore]";

export function attachLongPress(el: HTMLElement, opts: LongPressOptions): () => void {
  const holdMs = opts.holdMs ?? 500;
  const tolerance = opts.moveTolerancePx ?? 10;
  const active = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: { id: number; x: number; y: number } | undefined;
  // Set when a long press fired, so the click/tap that follows the finger lifting is swallowed
  // instead of also opening a point card underneath.
  let swallowClickUntil = 0;

  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    start = undefined;
  };

  const local = (clientX: number, clientY: number) => {
    const r = el.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const fire = (x: number, y: number) => {
    const lngLat = opts.toLngLat(x, y);
    if (!lngLat) return;
    swallowClickUntil = Date.now() + 800;
    opts.onLongPress({ x, y, lngLat });
  };

  const onDown = (e: PointerEvent) => {
    active.add(e.pointerId);
    // A second finger (pinch or two-finger pan) is never a long press.
    if (active.size > 1) {
      cancel();
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target as Element | null;
    if (target?.closest?.(INTERACTIVE)) return;
    const p = local(e.clientX, e.clientY);
    start = { id: e.pointerId, x: p.x, y: p.y };
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      const s = start;
      start = undefined;
      if (s) fire(s.x, s.y);
    }, holdMs);
  };

  const onMove = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const p = local(e.clientX, e.clientY);
    if (Math.hypot(p.x - start.x, p.y - start.y) > tolerance) cancel();
  };

  const onUp = (e: PointerEvent) => {
    active.delete(e.pointerId);
    if (start && e.pointerId === start.id) cancel();
  };

  const onCancel = (e: PointerEvent) => {
    active.delete(e.pointerId);
    cancel();
  };

  const onClick = (e: MouseEvent) => {
    if (Date.now() < swallowClickUntil) {
      swallowClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // The browser's own long-press menu (save image, copy, text selection) would cover ours on phones,
  // so it is always suppressed on the map. On desktop a right-click opens our menu instead.
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const target = e.target as Element | null;
    if (target?.closest?.(INTERACTIVE)) return;
    if (!opts.rightClickOpens) return;
    // Touch long-press also raises contextmenu on some browsers; only a real mouse right-click opens here.
    const pe = e as PointerEvent;
    if (pe.pointerType && pe.pointerType !== "mouse") return;
    if (e.button !== 2 && !(e.button === 0 && e.ctrlKey)) return;
    cancel();
    const p = local(e.clientX, e.clientY);
    fire(p.x, p.y);
  };

  const onSelectStart = (e: Event) => e.preventDefault();

  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onCancel);
  el.addEventListener("pointerleave", onCancel);
  el.addEventListener("click", onClick, true);
  el.addEventListener("contextmenu", onContextMenu);
  el.addEventListener("selectstart", onSelectStart);
  el.classList.add("lp-enabled");

  return () => {
    cancel();
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onCancel);
    el.removeEventListener("pointerleave", onCancel);
    el.removeEventListener("click", onClick, true);
    el.removeEventListener("contextmenu", onContextMenu);
    el.removeEventListener("selectstart", onSelectStart);
    el.classList.remove("lp-enabled");
  };
}

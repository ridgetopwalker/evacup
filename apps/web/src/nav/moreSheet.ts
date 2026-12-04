/**
 * The single "More" sheet on the phone route view.
 * Starts collapsed every time the route screen opens (not persisted).
 */
export function bindMoreSheet(root: HTMLElement, resize?: () => void): () => void {
  const sheet = root.querySelector<HTMLElement>("#nav-sheet.more-sheet");
  const openBtn = root.querySelector<HTMLButtonElement>("[data-more-open]");
  const closeBtn = root.querySelector<HTMLButtonElement>("[data-more-close]");
  const view = root.querySelector<HTMLElement>(".route-view");
  if (!sheet || !view) return () => undefined;

  const setOpen = (open: boolean) => {
    sheet.hidden = !open;
    view.classList.toggle("more-open", open);
    openBtn?.setAttribute("aria-expanded", String(open));
    if (open) closeBtn?.focus();
    else openBtn?.focus();
    resize?.();
  };

  const onOpen = () => setOpen(true);
  const onClose = () => setOpen(false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !sheet.hidden) setOpen(false);
  };

  let startY = 0;
  const grab = root.querySelector<HTMLElement>("[data-more-grab]");
  const bar = root.querySelector<HTMLElement>("#nav-bar");
  const onDown = (e: PointerEvent) => {
    startY = e.clientY;
  };
  const onUp = (e: PointerEvent) => {
    const dy = e.clientY - startY;
    // Opening is only the More button. A swipe up must not open the sheet.
    if (dy > 36) setOpen(false);
  };

  openBtn?.addEventListener("click", onOpen);
  closeBtn?.addEventListener("click", onClose);
  document.addEventListener("keydown", onKey);
  for (const el of [grab, bar]) {
    el?.addEventListener("pointerdown", onDown);
    el?.addEventListener("pointerup", onUp);
  }

  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  let mapPan: { x: number; y: number } | null = null;
  const onMapDown = (e: PointerEvent) => {
    mapPan = { x: e.clientX, y: e.clientY };
  };
  const onMapMove = (e: PointerEvent) => {
    if (!mapPan || sheet.hidden) return;
    if (Math.hypot(e.clientX - mapPan.x, e.clientY - mapPan.y) > 12) setOpen(false);
  };
  const onWheel = () => {
    if (!sheet.hidden) setOpen(false);
  };
  mapEl?.addEventListener("pointerdown", onMapDown);
  mapEl?.addEventListener("pointermove", onMapMove);
  mapEl?.addEventListener("wheel", onWheel, { passive: true });

  const onLayer = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-layer-toggle]") && !sheet.hidden) setOpen(false);
  };
  sheet.addEventListener("click", onLayer);

  const onAutoClose = () => {
    if (!sheet.hidden) setOpen(false);
  };
  view.addEventListener("evacup:more-close", onAutoClose);
  view.addEventListener("evacup:reroute", onAutoClose);
  view.addEventListener("evacup:arrived", onAutoClose);
  mapEl?.addEventListener("evacup:map-user-gesture", onAutoClose);

  return () => {
    openBtn?.removeEventListener("click", onOpen);
    closeBtn?.removeEventListener("click", onClose);
    document.removeEventListener("keydown", onKey);
    for (const el of [grab, bar]) {
      el?.removeEventListener("pointerdown", onDown);
      el?.removeEventListener("pointerup", onUp);
    }
    mapEl?.removeEventListener("pointerdown", onMapDown);
    mapEl?.removeEventListener("pointermove", onMapMove);
    mapEl?.removeEventListener("wheel", onWheel);
    sheet.removeEventListener("click", onLayer);
    view.removeEventListener("evacup:more-close", onAutoClose);
    view.removeEventListener("evacup:reroute", onAutoClose);
    view.removeEventListener("evacup:arrived", onAutoClose);
    mapEl?.removeEventListener("evacup:map-user-gesture", onAutoClose);
  };
}

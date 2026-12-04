import type { RouteView } from "../adapter/types";
import { directionRowsHtml, instructionCardFor } from "../screens/nav";
import type { NavProgress } from "./navProgress";
import { navCopy } from "./navCopy";
import { setNavView, type NavView } from "../tabs/navSession";
import { tabsCopy } from "../tabs/tabsCopy";

/**
 * Update the pinned turn card, the route state and the Directions list in place (no re-render, so the
 * scroll position of the list is never moved). Used by live fixes and by reroutes.
 */
export function updateNavCard(root: ParentNode, r: RouteView, live?: NavProgress, opts: { announceNewRoute?: boolean; scrollTop?: boolean } = {}): void {
  const view = root.querySelector<HTMLElement>(".route-view");
  const card = instructionCardFor(r, undefined, live);
  const main = root.querySelector<HTMLElement>("[data-instr-text]");
  if (main) {
    main.replaceChildren();
    if (card.street) {
      const lead = document.createElement("span");
      lead.className = "instr-lead";
      lead.textContent = card.lead ?? "";
      const street = document.createElement("span");
      street.className = "instr-street";
      street.dataset.instrStreet = "";
      street.textContent = card.street;
      main.append(lead, street);
    } else {
      main.textContent = card.text;
    }
  }
  const dist = root.querySelector<HTMLElement>("[data-instr-distance]");
  if (dist) dist.textContent = card.distance;
  view?.setAttribute("data-route-state", card.state);
  const list = root.querySelector<HTMLElement>("[data-dir-steps]");
  if (list) {
    const idx = live?.currentStepIndex;
    list.innerHTML = r.noRoute ? "" : directionRowsHtml(r, idx ?? -1);
    if (opts.scrollTop) root.querySelector<HTMLElement>("[data-dir-view]")?.scrollTo?.({ top: 0 });
  }
  if (r.noRoute) {
    // No route: the Directions segment is hidden and the view is Map.
    view?.setAttribute("data-nav-view", "map");
    root.querySelector<HTMLElement>("[data-view-switch]")?.setAttribute("hidden", "");
  }
  if (opts.announceNewRoute) {
    const live2 = root.querySelector<HTMLElement>("[data-nav-live]");
    if (live2) live2.textContent = navCopy.newRouteFound;
  }
}

/** Map | Directions switch. The choice is kept for the trip (navSession) and announced once. */
export function bindNavViewSwitch(root: ParentNode, onChange?: (v: NavView) => void): () => void {
  const sw = root.querySelector<HTMLElement>("[data-view-switch]");
  if (!sw) return () => undefined;
  const handler = (e: Event) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-nav-view-tab]");
    if (!btn) return;
    const v: NavView = btn.dataset.navViewTab === "directions" ? "directions" : "map";
    if (btn.getAttribute("aria-selected") === "true") return;
    setNavView(v);
    root.querySelector<HTMLElement>(".route-view")?.setAttribute("data-nav-view", v);
    sw.querySelectorAll<HTMLElement>("[data-nav-view-tab]").forEach((b) => {
      const on = b === btn;
      b.setAttribute("aria-selected", String(on));
      b.classList.toggle("selected", on);
    });
    const live = root.querySelector<HTMLElement>("[data-view-live]");
    if (live) live.textContent = v === "directions" ? tabsCopy.viewAnnounceDirections : tabsCopy.viewAnnounceMap;
    btn.focus();
    onChange?.(v);
  };
  sw.addEventListener("click", handler);
  return () => sw.removeEventListener("click", handler);
}

/** Toast: dismissible, gone after 5 s. The finding toast has no close button and stays until replaced. */
export function bindNavToast(root: ParentNode, ms = 5000): () => void {
  const toast = root.querySelector<HTMLElement>("[data-nav-toast]");
  if (!toast || toast.dataset.toastKind === "finding") return () => undefined;
  const timer = setTimeout(() => toast.remove(), ms);
  const x = toast.querySelector<HTMLElement>("[data-toast-dismiss]");
  const close = () => toast.remove();
  x?.addEventListener("click", close);
  return () => {
    clearTimeout(timer);
    x?.removeEventListener("click", close);
  };
}

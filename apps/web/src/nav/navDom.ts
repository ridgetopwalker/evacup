import type { RouteView } from "../adapter/types";
import { directionRowsHtml, instructionCardContentHtml, instructionCardFor, instructionCardLabel, routeHasSteps, toastHtml, type InstructionCard, type NavToast } from "../screens/nav";
import { formatDistance, type NavProgress } from "./navProgress";
import { navCopy } from "./navCopy";
import { setNavView, type NavView } from "../tabs/navSession";
import { tabsCopy } from "../tabs/tabsCopy";
import { t } from "../i18n/en";
import { esc } from "../ui/html";
import { icon } from "../ui/icons";

// Metres in one mile. The same number is also declared separately in coreAdapter.ts,
// navProgress.ts, detailsScreen.ts and screens/nav.ts.
const METERS_PER_MILE = 1609.344;

/**
 * Update the pinned turn card, the route state and the Directions list in place. Live fixes keep
 * the scroll position, while a new route can reset it.
 */
export function updateNavCard(root: ParentNode, r: RouteView, live?: NavProgress, opts: { announceNewRoute?: boolean; scrollTop?: boolean } = {}): InstructionCard {
  const view = root.querySelector<HTMLElement>(".route-view, [data-nav-route]");
  const card = instructionCardFor(r, undefined, live);
  const desktopTurn = root.querySelector<HTMLElement>("[data-desktop-turn]");
  if (desktopTurn && desktopTurn.textContent !== card.spoken) desktopTurn.textContent = card.spoken;
  const cardEl = root.querySelector<HTMLElement>("[data-instr-card]");
  if (cardEl) {
    cardEl.setAttribute("aria-label", instructionCardLabel(card));
    cardEl.classList.toggle("msg", card.state !== "navigating");
    cardEl.innerHTML = instructionCardContentHtml(card);
  }
  const announcement = root.querySelector<HTMLElement>("[data-nav-live]");
  const spoken = opts.announceNewRoute ? `${navCopy.newRouteFound} ${card.spoken}` : card.spoken;
  if (announcement && announcement.textContent !== spoken) announcement.textContent = spoken;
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
  } else if (routeHasSteps(r)) {
    root.querySelector<HTMLElement>("[data-view-switch]")?.removeAttribute("hidden");
  }
  return card;
}

/** Update the Directions destination row and map aria-label in place after a mid-trip destination change. */
export function updateNavDestination(
  root: ParentNode,
  r: RouteView,
  opts: { destinationTag?: string; destinationHazardLine?: string } = {},
): void {
  const mapEl = root.querySelector<HTMLElement>("[data-map]");
  if (mapEl) mapEl.setAttribute("aria-label", `${t("mapAriaPrefix")}${r.destinationName}`);
  const destText = root.querySelector<HTMLElement>("[data-dir-dest] .dir-dest-text");
  if (!destText) return;
  const walk =
    r.walkMinutes > 0
      ? `${esc(t("walk"))} ${esc(String(r.walkMinutes))} min · ${esc(formatDistance(r.walkMiles * METERS_PER_MILE))}`
      : "";
  destText.innerHTML = `<div class="dir-dest-name" data-dir-dest-name>${t("toPrefix")}${esc(r.destinationName)}</div>${
    walk ? `<div class="dir-dest-sub">${walk}</div>` : ""
  }${opts.destinationTag ? `<div class="dir-dest-tag" data-tag-custom>${esc(opts.destinationTag)}</div>` : ""}${
    opts.destinationHazardLine
      ? `<div class="dir-dest-hazard" data-dest-hazard>${icon("warning", 18)}<span>${esc(opts.destinationHazardLine)}</span></div>`
      : ""
  }`;
}

/** Replace any current nav toast in place and bind its dismiss button and 5 s timer. */
export function showNavToast(root: ParentNode, toast: NavToast, ms = 5000): () => void {
  root.querySelectorAll("[data-nav-toast]").forEach((el) => el.remove());
  const host = root.querySelector<HTMLElement>(".route-map") ?? root.querySelector<HTMLElement>(".route-view");
  if (!host) return () => undefined;
  host.insertAdjacentHTML("beforeend", toastHtml(toast));
  return bindNavToast(root, ms);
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

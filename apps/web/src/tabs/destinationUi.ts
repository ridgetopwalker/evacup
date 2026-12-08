import { esc } from "../ui/html";
import { icon } from "../ui/icons";
import type { EvacPoint, ScenarioId } from "../adapter/types";
import { phoneShell, type FrameOpts } from "../screens/shell";
import { fillTemplate, tabsCopy } from "./tabsCopy";
import { isCustom, isPassed, markPassed } from "./destination";

// One row of the destination chooser: the point, its straight-line distance text (empty
// without a fix), and whether it is the current destination or the nearest point.
export interface ChooserRow {
  point: EvacPoint;
  /** "0.4 mi northeast" (only with a fix). */
  distanceText: string;
  current: boolean;
  nearest: boolean;
}

/** Tags in Lawyer's words. Hazard only when the data says inZone true; unknown shows no tag. */
export function pointTagsHtml(p: EvacPoint, o: { current?: boolean; nearest?: boolean } = {}): string {
  const tags: string[] = [];
  if (o.current) tags.push(`<span class="dest-tag dest-tag-current" aria-current="true">${esc(tabsCopy.tagCurrent)}</span>`);
  if (p.inZone === true) tags.push(`<span class="dest-tag dest-tag-hazard" data-tag-hazard>${icon("warning", 16)}<span>${esc(tabsCopy.tagHazard)}</span></span>`);
  if (o.nearest && !isCustom(p)) tags.push(`<span class="dest-tag dest-tag-nearest">${esc(tabsCopy.tagNearest)}</span>`);
  if (isCustom(p)) tags.push(`<span class="dest-tag dest-tag-custom" data-tag-custom>${esc(tabsCopy.tagCustom)}</span>`);
  return tags.length ? `<span class="dest-tags">${tags.join("")}</span>` : "";
}

// One chooser button. A point inside the hazard zone gets a warning icon; the tags come from pointTagsHtml.
function rowHtml(r: ChooserRow): string {
  const p = r.point;
  return `<li><button type="button" class="chooser-row${r.current ? " is-current" : ""}" data-choose-id="${esc(p.id)}" data-in-zone="${
    p.inZone === true ? "1" : "0"
  }"${r.current ? ' aria-current="true"' : ""}><span class="icon-bubble">${icon(p.inZone === true ? "warning" : "pin")}</span><span class="label"><span class="point-row-name">${esc(
    p.name,
  )}</span>${r.distanceText ? `<span class="row-sub point-row-distance">${esc(r.distanceText)}</span>` : ""}${pointTagsHtml(p, {
    current: r.current,
    nearest: r.nearest,
  })}</span></button></li>`;
}

/** Full-screen destination chooser: no tab bar, no map. Tapping a row chooses it. */
export function chooserScreen(frame: FrameOpts, o: { rows: ChooserRow[]; backHref: string; scenario: ScenarioId; practice: boolean }): string {
  return phoneShell({
    frame,
    top: `<header class="header start-header chooser-header"><a class="back" href="${esc(o.backHref)}" aria-label="Back">${icon(
      "back",
    )} Back</a><h1 class="page-title chooser-title">${esc(tabsCopy.changeDestination)}</h1></header>`,
    body: `<div class="body chooser-body"><p class="chooser-hint" data-chooser-hint>${esc(tabsCopy.chooserHint)}</p><ul class="chooser-list" data-chooser-list>${o.rows
      .map(rowHtml)
      .join("")}</ul><div class="spacer"></div></div>`,
  });
}

/** Confirm shown when a hazard-zone point is chosen during an official Warning. Default: choose another. */
export function hazardConfirmHtml(pointName: string): string {
  return `<div class="stop-scrim" data-hazard-scrim><div class="stop-dialog" role="alertdialog" aria-modal="true" aria-labelledby="hz-title" aria-describedby="hz-body"><h2 id="hz-title" class="stop-title">${esc(
    tabsCopy.hazardConfirmTitle,
  )}</h2><p id="hz-body" class="stop-body">${esc(fillTemplate(tabsCopy.hazardConfirmBody, { point: pointName }))}</p><button type="button" class="stop-keep" data-hazard-other>${esc(
    tabsCopy.hazardChooseAnother,
  )}</button><button type="button" class="stop-stop" data-hazard-anyway>${esc(tabsCopy.hazardGoAnyway)}</button></div></div>`;
}

// Flow: outside a warning, or for a point not in the hazard zone, `commit` runs at once.
// Otherwise the dialog is added, the "Pick another" button (tabsCopy.hazardChooseAnother)
// takes focus, and a dummy history entry is pushed so the system Back button cancels the
// dialog. Closing the dialog tidies that entry up. With `reuseHistory` the entry already
// added by the risk dialog is replaced instead of adding a second one. The returned
// function closes the dialog.
/**
 * Choose a point. In a Warning, a point with inZone true needs a confirm first; 'Pick another'
 * is the default (focused). Back, outside tap and Esc all pick it. Otherwise commit at once.
 */
export function chooseWithConfirm(
  root: HTMLElement,
  p: EvacPoint,
  warning: boolean,
  commit: (usedHistory?: boolean) => void,
  opts: { reuseHistory?: boolean; prevState?: unknown } = {},
): (() => void) | undefined {
  if (!(warning && p.inZone === true)) {
    commit(false);
    return;
  }
  if (root.querySelector("[data-hazard-scrim]")) return;
  const opener = document.activeElement as HTMLElement | null;
  root.insertAdjacentHTML("beforeend", hazardConfirmHtml(p.name));
  const scrim = root.querySelector<HTMLElement>("[data-hazard-scrim]")!;
  const other = scrim.querySelector<HTMLButtonElement>("[data-hazard-other]")!;
  const anyway = scrim.querySelector<HTMLButtonElement>("[data-hazard-anyway]")!;
  other.focus();
  const dialogHref = location.href;
  const prevState = opts.reuseHistory ? (opts.prevState ?? null) : history.state;
  if (opts.reuseHistory) {
    history.replaceState({ evacupHazardConfirm: true }, "");
  } else {
    history.pushState({ evacupHazardConfirm: true }, "");
  }
  let done = false;
  const close = (mode: "cancel" | "popped" | "confirm") => {
    if (done) return;
    done = true;
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("popstate", onPop);
    scrim.removeEventListener("click", onClick);
    scrim.remove();
    opener?.focus?.();
    const hasDummy = Boolean((history.state as { evacupHazardConfirm?: boolean } | null)?.evacupHazardConfirm);
    if (mode !== "popped" && hasDummy) {
      history.replaceState(prevState, "");
      if (mode === "cancel" && location.href === dialogHref) history.back();
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close("cancel");
    } else if (e.key === "Tab") {
      e.preventDefault();
      (document.activeElement === other ? anyway : other).focus();
    }
  };
  const onPop = () => close("popped");
  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target === scrim || target.closest("[data-hazard-other]")) close("cancel");
    else if (target.closest("[data-hazard-anyway]")) {
      const beforeHref = location.href;
      close("confirm");
      commit(true);
      if (location.href === beforeHref) history.back();
    }
  };
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("popstate", onPop);
  scrim.addEventListener("click", onClick);
  return () => close("cancel");
}

// ---------------------------------------------------------------------------
// Risky destination checks (spec v4.2 section 6.5). Never block: the final button is always reachable.
// ---------------------------------------------------------------------------

export type RiskCase = "hazard" | "custom" | "farther";

// Note: in this code base only the tests dispatch this event; no app code does yet, so the
// "alert starts while a check is open" branch in confirmPick is reached only from tests.
/** A document event an alert source can dispatch when an official alert starts. */
export const ALERT_START_EVENT = "evacup:alert-start";

/**
 * Hazard (inZone true) beats custom beats farther official. The recommended nearest, the current
 * destination and a point that already passed its checks this trip trigger nothing. inZone unknown is not hazard.
 */
export function classifyPick(p: EvacPoint, o: { nearestId?: string; currentId?: string }): RiskCase | null {
  if (p.id === o.nearestId || p.id === o.currentId || isPassed(p.id)) return null;
  if (p.inZone === true) return "hazard";
  if (isCustom(p)) return "custom";
  return "farther";
}

// One screen of the multi-step risk check: title, body, the label of the forward button, and
// an optional checkbox that must be ticked before the forward button works.
interface RiskStep {
  title: string;
  body: string;
  next: string;
  checkbox?: string;
}

// The steps for each case: a hazard-zone point gets three (hazard, a second check, then a
// final one with a tick box), the user's own point gets two, a farther official point one.
function stepsFor(c: RiskCase, name: string): RiskStep[] {
  const f = (x: string) => fillTemplate(x, { point: name });
  const c2: RiskStep = { title: f(tabsCopy.c2Title), body: f(tabsCopy.c2Body), next: tabsCopy.c2Next };
  if (c === "hazard") {
    return [
      { title: f(tabsCopy.c1HazardTitle), body: f(tabsCopy.c1HazardBody), next: tabsCopy.continue },
      c2,
      { title: f(tabsCopy.c3Title), body: f(tabsCopy.c3Body), next: tabsCopy.goThere, checkbox: f(tabsCopy.c3Check) },
    ];
  }
  if (c === "custom") return [{ title: f(tabsCopy.c1CustomTitle), body: f(tabsCopy.c1CustomBody), next: tabsCopy.continue }, c2];
  return [{ title: f(tabsCopy.c1FartherTitle), body: f(tabsCopy.c1FartherBody), next: tabsCopy.goThere }];
}

// One step's markup. When the step has a checkbox the forward button is marked
// `aria-disabled` (not `disabled`) until it is ticked, so a tap still reaches the click
// handler, which announces the "tick first" message.
function riskDialogHtml(step: RiskStep, n: number, total: number): string {
  const label = total > 1 ? `<p class="risk-step" data-risk-step>${esc(fillTemplate(tabsCopy.checkLabel, { n: String(n), total: String(total) }))}</p>` : "";
  const box = step.checkbox
    ? `<label class="risk-check" data-risk-check-row><input type="checkbox" data-risk-box /><span>${esc(step.checkbox)}</span></label>`
    : "";
  return `${label}<h2 id="risk-title" class="stop-title">${esc(step.title)}</h2><div class="risk-scroll"><p id="risk-body" class="stop-body">${esc(
    step.body,
  )}</p>${box}</div><button type="button" class="stop-keep" data-risk-other>${esc(tabsCopy.pickAnother)}</button><button type="button" class="stop-stop risk-next" data-risk-next${
    step.checkbox ? ' aria-disabled="true"' : ""
  }>${esc(step.next)}</button><div class="sr-only" role="status" aria-live="polite" data-risk-live></div>`;
}

// Implementation notes: `done` records the point as passed for this trip and then commits.
// The risk dialog keeps its own history entry (`evacupRiskCheck`), and `close` restores the
// previous history state on cancel or confirm; a Back press ("popped") has already moved
// the history, so nothing is restored then. The returned function closes whatever dialog is open.
/**
 * Choose a point with the v4.2 confirms.
 * - Official alert active (Warning, Watch or Advisory): a hazard-zone pick gets ONE confirm; nothing else is asked.
 * - No official alert: hazard = 3 steps, custom = 2, official non-nearest = 1.
 * [Pick another] is the default at every step; Back, Esc and a scrim tap pick it and end the sequence.
 * If an alert starts mid-check, a non-zone pick proceeds and a zone pick collapses to the one alert confirm.
 */
export function confirmPick(
  root: HTMLElement,
  p: EvacPoint,
  ctx: { alertActive: boolean; nearestId?: string; currentId?: string },
  commit: (usedHistory?: boolean) => void,
): (() => void) | undefined {
  const risk = classifyPick(p, ctx);
  const done = (usedHistory?: boolean) => {
    markPassed(p.id);
    commit(usedHistory);
  };
  if (!risk) {
    commit(false);
    return;
  }
  if (ctx.alertActive) {
    if (risk === "hazard") return chooseWithConfirm(root, p, true, done);
    commit(false);
    return;
  }
  if (root.querySelector("[data-risk-scrim]")) return;
  const steps = stepsFor(risk, p.name);
  let i = 0;
  const opener = document.activeElement as HTMLElement | null;
  root.insertAdjacentHTML(
    "beforeend",
    `<div class="stop-scrim" data-risk-scrim><div class="stop-dialog risk-dialog" role="alertdialog" aria-modal="true" aria-labelledby="risk-title" aria-describedby="risk-body" data-risk-dialog></div></div>`,
  );
  const scrim = root.querySelector<HTMLElement>("[data-risk-scrim]")!;
  const dialog = scrim.querySelector<HTMLElement>("[data-risk-dialog]")!;
  const dialogHref = location.href;
  const prevState = history.state;
  let finished = false;
  let disposeHazard: (() => void) | undefined;
  const close = (mode: "cancel" | "popped" | "confirm" | "collapse") => {
    if (finished) return;
    finished = true;
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener(ALERT_START_EVENT, onAlert);
    window.removeEventListener("popstate", onPop);
    scrim.removeEventListener("click", onClick);
    dialog.removeEventListener("change", onChange, true);
    scrim.remove();
    opener?.focus?.();
    const hasDummy = Boolean((history.state as { evacupRiskCheck?: boolean } | null)?.evacupRiskCheck);
    if ((mode === "cancel" || mode === "confirm") && hasDummy) {
      history.replaceState(prevState, "");
      if (mode === "cancel" && location.href === dialogHref) history.back();
    }
  };
  const render = () => {
    dialog.innerHTML = riskDialogHtml(steps[i]!, i + 1, steps.length);
    dialog.querySelector<HTMLButtonElement>("[data-risk-other]")?.focus();
    const live = dialog.querySelector<HTMLElement>("[data-risk-live]");
    if (live) live.textContent = steps[i]!.title;
  };
  const commitAndClose = () => {
    const beforeHref = location.href;
    close("confirm");
    done(true);
    if (location.href === beforeHref) history.back();
  };
  const onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target === scrim || target.closest("[data-risk-other]")) {
      close("cancel");
      return;
    }
    const next = target.closest("[data-risk-next]");
    if (!next) return;
    if (next.getAttribute("aria-disabled") === "true") {
      const live = dialog.querySelector<HTMLElement>("[data-risk-live]");
      if (live) live.textContent = tabsCopy.tickFirst;
    } else if (i < steps.length - 1) {
      i += 1;
      render();
    } else {
      commitAndClose();
    }
  };
  const onChange = (e: Event) => {
    const box = e.target as HTMLInputElement;
    if (!box.matches("[data-risk-box]")) return;
    const next = dialog.querySelector("[data-risk-next]");
    if (box.checked) next?.removeAttribute("aria-disabled");
    else next?.setAttribute("aria-disabled", "true");
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close("cancel");
    } else if (e.key === "Tab") {
      const f = [...dialog.querySelectorAll<HTMLElement>("button, input")];
      if (!f.length) return;
      const at = f.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      f[((e.shiftKey ? at - 1 : at + 1) + f.length) % f.length]!.focus();
    }
  };
  const onPop = () => close("popped");
  const onAlert = () => {
    if (risk === "hazard") {
      // Collapse onto the same dummy history entry without pushing a second one.
      close("collapse");
      disposeHazard = chooseWithConfirm(root, p, true, done, { reuseHistory: true, prevState });
    } else {
      commitAndClose();
    }
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener(ALERT_START_EVENT, onAlert);
  window.addEventListener("popstate", onPop);
  scrim.addEventListener("click", onClick);
  dialog.addEventListener("change", onChange, true);
  history.pushState({ evacupRiskCheck: true }, "");
  render();
  return () => {
    if (disposeHazard) disposeHazard();
    else close("cancel");
  };
}

import "./styles.css";
import "./app.css";
import { createMockAdapter } from "./adapter/mockAdapter";
import type { ScenarioId } from "./adapter/types";
import { parseRoute } from "./router";
import { decisionScreen } from "./screens/decision";
import { navDesktopScreen, navPhoneScreen } from "./screens/nav";
import { alertDetailScreen, mapsScreen, pointsScreen, practiceScreen } from "./screens/other";
import type { FrameOpts } from "./screens/shell";
import { mountMap } from "./ui/map";

const core = createMockAdapter();
const app = document.getElementById("app") as HTMLElement;
let unmountMap: (() => void) | null = null;

const DESKTOP_MIN_WIDTH = 900;

async function render(): Promise<void> {
  const route = parseRoute(location.hash, location.search);
  const frame: FrameOpts = { frame: route.frame, mockPill: route.frame };
  document.body.classList.toggle("framed", route.frame);
  if (unmountMap) {
    unmountMap();
    unmountMap = null;
  }

  let html = "";
  const practice = route.practice;
  switch (route.name) {
    case "home":
      html = decisionScreen(await core.getDecision("safe"), frame);
      break;
    case "go":
    case "go-now":
    case "stay":
      html = decisionScreen(await core.getDecision(route.name as ScenarioId, { practice }), frame);
      break;
    case "nav": {
      const r = await core.getRoute(route.scenario);
      const desktop = route.desktop || window.innerWidth >= DESKTOP_MIN_WIDTH;
      html = desktop ? navDesktopScreen(r, frame) : navPhoneScreen(r, frame);
      break;
    }
    case "alert":
      html = alertDetailScreen(frame);
      break;
    case "practice":
      html = practiceScreen(frame);
      break;
    case "points":
      html = pointsScreen(await core.listPoints(), frame);
      break;
    case "maps":
      html = mapsScreen(await core.getMapPack(), frame);
      break;
    default:
      location.replace("#/home");
      return;
  }
  app.innerHTML = html;
  bindInteractions();

  const mapEl = app.querySelector<HTMLElement>("[data-map]");
  if (mapEl) {
    const r = await core.getRoute(route.scenario);
    unmountMap = await mountMap(mapEl, r);
  }
  document.title = titleFor(route.name);
}

function titleFor(name: string): string {
  const t: Record<string, string> = {
    home: "EvacUp",
    go: "GO · EvacUp",
    "go-now": "GO NOW · EvacUp",
    nav: "Route to high ground · EvacUp",
    stay: "STAY · EvacUp",
    alert: "Alert detail · EvacUp",
    practice: "Practice · EvacUp",
    points: "My evacuation points · EvacUp",
    maps: "Offline maps · EvacUp",
  };
  return t[name] ?? "EvacUp";
}

function setOpen(el: Element, open: boolean) {
  el.classList.toggle("open", open);
  const btn = el.querySelector<HTMLElement>("[aria-expanded]");
  if (btn) btn.setAttribute("aria-expanded", String(open));
}

function bindInteractions() {
  // Expandable rows start collapsed; tap toggles in place.
  app.querySelectorAll<HTMLButtonElement>(".acc > .acc-row").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-toggle-autodownload]")) return;
      const acc = btn.closest(".acc");
      if (acc) setOpen(acc, !acc.classList.contains("open"));
    });
  });
  // Nav bottom sheet (phone).
  app.querySelectorAll<HTMLElement>("[data-sheet-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sheet = btn.closest(".sheet-slim");
      if (sheet) setOpen(sheet, !sheet.classList.contains("open"));
    });
  });
  // Auto-download toggle (browser-only setting).
  const toggle = app.querySelector<HTMLElement>("[data-toggle-autodownload]");
  if (toggle) {
    const flip = async (e: Event) => {
      e.stopPropagation();
      const on = toggle.getAttribute("aria-checked") !== "true";
      toggle.setAttribute("aria-checked", String(on));
      toggle.setAttribute("aria-label", `Auto-download on alert, ${on ? "on" : "off"}`);
      toggle.classList.toggle("off", !on);
      await core.setAutoDownload(on);
    };
    toggle.addEventListener("click", flip);
    toggle.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        void flip(e);
      }
    });
  }
  // Add a point (stored only in this browser).
  const addBtn = app.querySelector<HTMLElement>("[data-add-point]");
  const form = app.querySelector<HTMLFormElement>("#add-point-form");
  if (addBtn && form) {
    addBtn.addEventListener("click", () => {
      form.hidden = false;
      form.querySelector<HTMLInputElement>("input")?.focus();
    });
    form.querySelector<HTMLElement>("[data-cancel-add]")?.addEventListener("click", () => {
      form.hidden = true;
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = form.querySelector<HTMLInputElement>("input");
      const name = input?.value.trim() ?? "";
      if (!name) return;
      await core.addCustomPoint({ name });
      await render();
    });
  }
}

window.addEventListener("hashchange", () => void render());
let lastDesktop = window.innerWidth >= DESKTOP_MIN_WIDTH;
window.addEventListener("resize", () => {
  const d = window.innerWidth >= DESKTOP_MIN_WIDTH;
  if (d !== lastDesktop) {
    lastDesktop = d;
    void render();
  }
});
void render();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* offline shell is best-effort */
    });
  });
}

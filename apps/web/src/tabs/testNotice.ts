import { browserStore, type KeyValueStore } from "../adapter/storage";
import { isOfficialAlert, type AlertKind } from "./alertState";

/**
 * "Show test-build notice" switch (Lawyer L5, private Sean-only test).
 * Stored per device in localStorage `evacup.showTestNotice`; absent = On.
 * The switch is available in local development with the private test flag.
 * Shared builds always show the banner.
 */
export const TEST_NOTICE_PREF_KEY = "evacup.showTestNotice";

/** A local development server can opt in with `VITE_ALLOW_HIDE_TEST_NOTICE`. */
export function allowHideTestNotice(): boolean {
  const flag = import.meta.env.VITE_ALLOW_HIDE_TEST_NOTICE;
  return import.meta.env.DEV && (flag === "1" || flag === "true");
}

/** The saved switch value. Anything except "0" (including nothing saved) means the notice is shown. */
export function loadShowTestNotice(store: KeyValueStore = browserStore()): boolean {
  return store.get(TEST_NOTICE_PREF_KEY) !== "0";
}

/** Save the switch value ("1" or "0") on this device. */
export function saveShowTestNotice(on: boolean, store: KeyValueStore = browserStore()): void {
  store.set(TEST_NOTICE_PREF_KEY, on ? "1" : "0");
}

// What decides whether the banner is forced on: the alert state and which screens are open.
export interface BannerContext {
  alertKind: AlertKind;
  /** GO NOW start screen (no Warning). */
  startScreen?: boolean;
  /** Nav start card visible. */
  navStartCard?: boolean;
}

/** Forced on, ignoring the switch: any official alert, the GO NOW start screen, every nav start card. */
export function isBannerForced(ctx: BannerContext): boolean {
  return isOfficialAlert(ctx.alertKind) || Boolean(ctx.startScreen) || Boolean(ctx.navStartCard);
}

/**
 * Whether to draw the test-build banner. A forced case always shows it. Otherwise it is
 * shown unless this build allows hiding it and the saved switch is off. `opts` lets tests
 * override the build flag and the saved value.
 */
export function bannerVisible(ctx: BannerContext, opts: { allowHide?: boolean; showPref?: boolean } = {}): boolean {
  if (isBannerForced(ctx)) return true;
  const allowHide = opts.allowHide ?? allowHideTestNotice();
  if (!allowHide) return true;
  return opts.showPref ?? loadShowTestNotice();
}

import { browserStore, type KeyValueStore } from "../adapter/storage";
import { isOfficialAlert, type AlertKind } from "./alertState";

/**
 * "Show test-build notice" switch (Lawyer L5, private Sean-only test).
 * Stored per device in localStorage `evacup.showTestNotice`; absent = On.
 * The switch exists only when the private-test build flag is on
 * (`VITE_ALLOW_HIDE_TEST_NOTICE=1`). Shared builds always show the banner.
 */
export const TEST_NOTICE_PREF_KEY = "evacup.showTestNotice";

export function allowHideTestNotice(env: Record<string, unknown> = import.meta.env as unknown as Record<string, unknown>): boolean {
  return env.VITE_ALLOW_HIDE_TEST_NOTICE === "1" || env.VITE_ALLOW_HIDE_TEST_NOTICE === "true";
}

export function loadShowTestNotice(store: KeyValueStore = browserStore()): boolean {
  return store.get(TEST_NOTICE_PREF_KEY) !== "0";
}

export function saveShowTestNotice(on: boolean, store: KeyValueStore = browserStore()): void {
  store.set(TEST_NOTICE_PREF_KEY, on ? "1" : "0");
}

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

export function bannerVisible(ctx: BannerContext, opts: { allowHide?: boolean; showPref?: boolean } = {}): boolean {
  if (isBannerForced(ctx)) return true;
  const allowHide = opts.allowHide ?? allowHideTestNotice();
  if (!allowHide) return true;
  return opts.showPref ?? loadShowTestNotice();
}

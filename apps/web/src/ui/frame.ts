/**
 * Screenshot-only phone chrome. The approved mockups are drawn inside a 390x844
 * phone frame with a status bar (54px) and home indicator (28px). Adding
 * `?frame=1` to the URL draws that chrome so app screenshots line up with the
 * mockups. It is never shown in normal use.
 */
export const STATUS_BAR = `<div class="status" data-frame-chrome><span>12:24</span><div class="right"><svg width="17" height="12" viewBox="0 0 17 12" fill="currentColor" aria-hidden="true"><rect x="0" y="8" width="3" height="4" rx="0.6"/><rect x="4.5" y="5.5" width="3" height="6.5" rx="0.6"/><rect x="9" y="3" width="3" height="9" rx="0.6"/><rect x="13.5" y="0" width="3" height="12" rx="0.6" opacity=".35"/></svg><svg width="16" height="12" viewBox="0 0 16 12" fill="currentColor" aria-hidden="true"><path d="M8 10.6a1.15 1.15 0 1 0 0-2.3 1.15 1.15 0 0 0 0 2.3Z"/><path d="M4.4 7.3a5.1 5.1 0 0 1 7.2 0l-1.1 1.1a3.5 3.5 0 0 0-5 0L4.4 7.3Z" opacity=".9"/><path d="M1.6 4.5a9 9 0 0 1 12.8 0l-1.15 1.15a7.3 7.3 0 0 0-10.5 0L1.6 4.5Z" opacity=".55"/></svg><svg width="27" height="12" viewBox="0 0 27 12" fill="currentColor" aria-hidden="true"><rect x="0.6" y="0.6" width="23.5" height="10.8" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.2"/><rect x="2.3" y="2.3" width="18" height="7.4" rx="1.2"/><rect x="24.6" y="3.4" width="2" height="5.2" rx="0.8" opacity=".7"/></svg></div></div>`;

// The matching bottom bar for the screenshot frame above (also shown only with `?frame=1`).
export const HOME_INDICATOR = `<div class="home-indicator" data-frame-chrome><i></i></div>`;

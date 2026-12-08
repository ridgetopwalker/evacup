import type { IconName } from "../adapter/types";

/** Inline SVG icons copied from the approved mockups. */
const ICONS: Record<IconName, string> = {
  check: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5" stroke-width="2"/><path d="M7.5 12.5 L10.5 15.5 L16.5 9"/></svg>`,
  pin: `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z"/><circle cx="12" cy="10" r="2.4" fill="#f5f4f2"/></svg>`,
  chevron: `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`,
  download: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v10"/><path d="M7.5 10.5 L12 15 l4.5-4.5"/><path d="M5 19h14"/></svg>`,
  people: `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="8" r="2.4"/><circle cx="16" cy="9" r="2"/><path d="M3.8 18.5c.4-3.2 2.8-5 5.3-5s4.8 1.8 5.2 5H3.8Z"/><path d="M14.2 18.5c.2-1.8 1-3.2 2.2-4 1.4.4 3.2 1.6 3.8 4h-6Z" opacity=".9"/></svg>`,
  info: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 10.5v5"/><circle cx="12" cy="7.6" r="1.1" fill="currentColor" stroke="none"/></svg>`,
  "up-arrow": `<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.2 L20 14.2 H15.2 V20.8 H8.8 V14.2 H4 Z"/></svg>`,
  back: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`,
  external: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 5h5v5"/><path d="M19 5 10 14"/><path d="M17 13.5V18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4.5"/></svg>`,
  waves: `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 16c2.2-3 4.2-3 6.2 0 2-3 4-3 6.2 0 2.2-3 4.2-3 6.6 0V20H2v-4Z"/><path d="M2 10c2.2-3 4.2-3 6.2 0 2-3 4-3 6.2 0 2.2-3 4.2-3 6.6 0v2.2c-2.2-2.4-4.2-2.4-6.4.2-2.2-2.6-4.2-2.6-6.4.2-2-2.2-3.8-2.4-6.2.2V10Z" opacity=".85"/></svg>`,
  plus: `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  warning: `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3.2 L22 20.2 H2 Z"/><rect x="11" y="9" width="2" height="6.2" fill="#fbf3e0"/><rect x="11" y="16.4" width="2" height="2" fill="#fbf3e0"/></svg>`,
};

/**
 * Return the inline SVG for an icon. With `size`, the fixed width and height in the SVG
 * are replaced so the icon renders as a `size` x `size` square. Icons without a
 * width/height pair (such as the chevron, which is sized by CSS) are returned unchanged.
 */
export function icon(name: IconName, size?: number): string {
  let s = ICONS[name];
  if (size) s = s.replace(/width="\d+" height="\d+"/, `width="${size}" height="${size}"`);
  return s;
}

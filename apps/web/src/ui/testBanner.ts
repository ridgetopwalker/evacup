/** Visible on every screen of the Access-hosted M1 preview build. */
export const TEST_BUILD_BANNER_TEXT =
  "Test build. Not for real emergency use. Follow official instructions.";

/**
 * Banner markup with the fixed text above. Nothing in apps/web/src calls this: the app draws
 * the banner with testBannerFlowHtml (tabs/shellChrome.ts), and tabs/testNotice.ts decides
 * when it shows. A build with VITE_ALLOW_HIDE_TEST_NOTICE set to "1" or "true" lets the user
 * hide it outside the forced cases.
 */
export function testBuildBannerHtml(): string {
  return `<div class="test-build-banner" role="status">${TEST_BUILD_BANNER_TEXT}</div>`;
}

/** Visible on every screen of the Access-hosted M1 preview build. */
export const TEST_BUILD_BANNER_TEXT =
  "Test build. Not for real emergency use. Follow official instructions.";

export function testBuildBannerHtml(): string {
  return `<div class="test-build-banner" role="status">${TEST_BUILD_BANNER_TEXT}</div>`;
}

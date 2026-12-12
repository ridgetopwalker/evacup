/** Opt previews into test behavior with the Vite flag and let the test runner exercise it in test mode. */
export function testToolsEnabled(env: { VITE_TEST_TOOLS?: string; MODE?: string } = import.meta.env): boolean {
  return env.VITE_TEST_TOOLS === "1" || env.MODE === "test";
}

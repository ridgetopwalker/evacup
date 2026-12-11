export function testToolsEnabled(env: { VITE_TEST_TOOLS?: string; MODE?: string } = import.meta.env): boolean {
  return env.VITE_TEST_TOOLS === "1" || env.MODE === "test";
}

import type { EvacCoreAdapter } from "../src/adapter/types";
import { AREA_STORAGE_KEY } from "../src/area/areaState";

/** The older screen and trip tests start after the first-run picker. */
export function seedStoredArea(packId = "mock", name = "Seaside, OR"): void {
  localStorage.setItem(AREA_STORAGE_KEY, JSON.stringify({ packId, kind: "region", name, source: "chosen" }));
}

export async function seedAdapterArea(adapter: EvacCoreAdapter): Promise<void> {
  const pack = await adapter.getAreaPack?.();
  if (pack) seedStoredArea(pack.packId, pack.region);
}

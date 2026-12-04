import { once } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { expect, it } from "vitest";
import type { RerouteResult, RouteResult } from "../src/index.js";

const packPath = process.env.EVACUP_PERF_PACK ?? "/workspace/evacup-m1/pack-build/seaside-local-signed-f0c8f32";
const packMissing = !existsSync(packPath);
if (packMissing) console.info(`Skipping router performance test. Local pack missing at ${packPath} (EVACUP_PERF_PACK).`);

interface PerfResult {
  route: RouteResult;
  reroute?: RerouteResult;
  buildMs: number;
  routeMs: number;
  totalMs: number;
  rerouteMs: number;
}

it.skipIf(packMissing)("constructs and routes with every signed pack zone in under two seconds", async () => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("./router-perf-worker.ts", import.meta.url))],
    platform: "node",
    format: "cjs",
    bundle: true,
    write: false,
  });
  // Run the synchronous router in a separate thread so the guard can stop a stalled precompute.
  const worker = new Worker(outputFiles[0].text, { eval: true, workerData: packPath });
  try {
    const [result] = await once(worker, "message", { signal: AbortSignal.timeout(5000) }) as [PerfResult];
    const { route, reroute, buildMs, routeMs, totalMs, rerouteMs } = result;
    console.info(`Signed pack router: ${buildMs.toFixed(1)} ms construction + ${routeMs.toFixed(1)} ms route = ${totalMs.toFixed(1)} ms total.`);
    console.info(`Signed pack same-target reroute: ${rerouteMs.toFixed(1)} ms.`);
    expect(totalMs).toBeLessThan(2000);
    expect(rerouteMs).toBeLessThan(500);
    expect(route.status).toBe("ok");
    if (route.status === "ok") {
      expect(route.distanceM).toBeGreaterThan(0);
      expect(reroute).toMatchObject({ status: "ok", targetSafePointId: route.targetSafePointId });
    }
  } finally {
    await worker.terminate();
  }
}, 10_000);

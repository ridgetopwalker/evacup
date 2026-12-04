# EvacUp

EvacUp is an always-free, open-source emergency evacuation project. The first scenario is tsunami evacuation on the Oregon and Washington coasts. M0 contains the shared TypeScript core, a local Cloudflare Worker skeleton, and synthetic data for offline development.

EvacUp is not an official source and comes with no warranty. Use it alongside Wireless Emergency Alerts (WEA), sirens, and instructions from emergency officials. Follow official instructions for your location. An empty or stale snapshot provides no all-clear. The synthetic Seaside pack is for development and must never guide an evacuation.

## Build and test

Use Node.js 20.19+ or Node.js 22.12+ from a supported release line, with npm.

```sh
npm install
npm run typecheck
npm test
npm run build
```

The build checks that the public core entry point bundles for browsers. Tests use synthetic fixtures and in-memory services, with no network access. `@evacup/core` exposes geometry, CAP and NWS parsing, the versioned rules evaluator, pack verification, and routing. See [the architecture](docs/ARCHITECTURE.md).

If you already have Wrangler installed, run `wrangler dev --local` from `packages/worker` to use the local bindings in its configuration. The local configuration opts into the Seaside region example. The Worker can serve multiple pack snapshots from the same KV value. [Regional Worker configuration](docs/ARCHITECTURE.md#local-worker) The [web workspace](apps/web/README.md) is reserved for the UI stream.

The code and synthetic fixtures use [Apache-2.0](LICENSE). See the [NOTICE](NOTICE) and [data license notes](docs/DATA-LICENSES.md) for attribution and reuse.

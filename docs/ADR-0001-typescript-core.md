# ADR 0001 · TypeScript shared core

**Status** Accepted for M0.

The first shippable test target is a web app. TypeScript fits that target and the Worker, and it lets M0 exercise geometry, rules, CAP normalization, pack reading, and routing through the same public API in Node and browsers. Platform I/O stays outside the core. The rules table and test vectors are versioned JSON.

Kotlin Multiplatform was considered for a launch that included phones. A web-first milestone would put Kotlin/JS or Wasm on the initial delivery path. Android and iOS will use the same pack format and replay the same vectors against their implementations. The team can reconsider KMP after web behavior and the pack contract stabilize.

The core uses ESM and Web Crypto for pack integrity. Keep APIs and fixtures portable, and use the browser bundle check to catch Node-only imports. Keep any platform adapters in their respective workspaces.

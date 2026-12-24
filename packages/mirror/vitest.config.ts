import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@evacup\/core$/, replacement: fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) },
      { find: /^@evacup\/trust$/, replacement: fileURLToPath(new URL("../trust/src/index.ts", import.meta.url)) },
    ],
  },
});

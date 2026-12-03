import { defineConfig } from "vite";
import { evacupSwPlugin } from "./scripts/evacup-sw";

export default defineConfig({
  base: "./",
  build: { target: "es2022", sourcemap: false },
  plugins: [evacupSwPlugin()],
});

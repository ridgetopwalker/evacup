import { defineConfig } from "vite";
import { evacupSwPlugin } from "./scripts/evacup-sw";
import { packIndexPlugin } from "./scripts/pack-index";

export default defineConfig({
  base: "./",
  build: { target: "es2022", sourcemap: false },
  plugins: [packIndexPlugin(), evacupSwPlugin()],
});

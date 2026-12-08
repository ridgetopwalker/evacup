import "./styles.css";
import "./app.css";
import "./area/area.css";
import { createBrowserCoreAdapter } from "./adapter/browserPack";
import { createNoDataAdapter } from "./adapter/noDataAdapter";
import { createApp } from "./app";
import { asset } from "./ui/html";

const root = document.getElementById("app") as HTMLElement;
void (async () => {
  try {
    const core = await createBrowserCoreAdapter();
    const app = createApp(root, core);
    await app.render();
  } catch {
    // The bundled pack or alert fixtures failed to load. Never show an all clear or mock data here.
    location.hash = "#/no-data";
    const app = createApp(root, createNoDataAdapter());
    await app.render();
  }
})();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(asset("sw.js")).catch(() => {
      /* offline shell is best-effort */
    });
  });
}

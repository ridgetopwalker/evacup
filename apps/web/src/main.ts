import "./styles.css";
import "./app.css";
import { createMockAdapter } from "./adapter/mockAdapter";
import { createApp } from "./app";
import { asset } from "./ui/html";

const root = document.getElementById("app") as HTMLElement;
const app = createApp(root, createMockAdapter());
void app.render();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(asset("sw.js")).catch(() => {
      /* offline shell is best-effort */
    });
  });
}

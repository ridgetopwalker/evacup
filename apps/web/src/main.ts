import "./styles.css";
import "./app.css";
import "./area/area.css";
import { bootstrapApp } from "./bootstrap";
import { asset } from "./ui/html";

const root = document.getElementById("app") as HTMLElement;
void bootstrapApp(root);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(asset("sw.js")).catch(() => {
      /* offline shell is best-effort */
    });
  });
}

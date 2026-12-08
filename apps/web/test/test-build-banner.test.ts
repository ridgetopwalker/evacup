import { seedStoredArea } from "./area-setup";
import { beforeEach, describe, expect, it } from "vitest";
import { createMockAdapter } from "../src/adapter/mockAdapter";
import { memoryStore } from "../src/adapter/storage";
import { createApp } from "../src/app";
import { TEST_BUILD_BANNER_TEXT } from "../src/ui/testBanner";

describe("test-build banner", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    document.body.className = "";
    seedStoredArea();
  });

  async function renderAt(hash: string) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const app = createApp(root, createMockAdapter(memoryStore()), { desktopMinWidth: 10_000 });
    history.replaceState(null, "", hash);
    await app.render();
    return { root, app };
  }

  it("is visible on the home screen", async () => {
    const { root, app } = await renderAt("#/home");
    const banner = root.querySelector(".test-build-banner");
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toBe(TEST_BUILD_BANNER_TEXT);
    expect(banner?.textContent).toBe(
      "Test build. Not for real emergency use. Follow official instructions.",
    );
    expect(document.body.classList.contains("has-test-banner")).toBe(true);
    app.destroy();
  });

  it("is visible on maps, points, and About", async () => {
    for (const hash of ["#/maps", "#/points", "#/about"]) {
      const { root, app } = await renderAt(hash);
      expect(root.querySelector(".test-build-banner")?.textContent).toBe(TEST_BUILD_BANNER_TEXT);
      app.destroy();
    }
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeStartCard, endNavSession, ensureNavSession, isStartCardOpen } from "../src/tabs/navSession";
import { loadShowTestNotice, saveShowTestNotice } from "../src/tabs/testNotice";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  endNavSession();
});

it("reads back a test notice preference when browser storage rejects the write", () => {
  saveShowTestNotice(true);
  const original = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === "evacup.showTestNotice") throw new Error("Storage quota reached");
    original.call(this, key, value);
  });
  expect(() => saveShowTestNotice(false)).not.toThrow();
  expect(loadShowTestNotice()).toBe(false);
  write.mockRestore();
  saveShowTestNotice(true);
  expect(loadShowTestNotice()).toBe(true);
});

it("keeps a dismissed start card closed after session storage rejects the write", () => {
  ensureNavSession();
  expect(isStartCardOpen()).toBe(true);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage write blocked"); });
  closeStartCard();
  ensureNavSession();
  expect(isStartCardOpen()).toBe(false);
  write.mockRestore();
  endNavSession();
  ensureNavSession();
  expect(isStartCardOpen()).toBe(true);
});

it("opens the start card only during a navigation session", () => {
  expect(isStartCardOpen()).toBe(false);
  ensureNavSession();
  expect(isStartCardOpen()).toBe(true);
  endNavSession();
  expect(isStartCardOpen()).toBe(false);
});

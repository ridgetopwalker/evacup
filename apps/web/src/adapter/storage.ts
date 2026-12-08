/**
 * Browser-only storage. Nothing about users is sent to any server.
 * Falls back to memory when localStorage is unavailable (private mode, tests).
 */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

// In-memory fallback store. Its contents are lost on reload.
class MemoryStore implements KeyValueStore {
  private m = new Map<string, string>();
  get(key: string) {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  set(key: string, value: string) {
    this.m.set(key, value);
  }
}

/**
 * The device's localStorage, or an in-memory store if localStorage is missing or throws
 * (private browsing, tests). A write-and-remove probe finds storage that exists but
 * refuses writes. Note that `set` on the localStorage path can still throw later (for
 * example when the storage is full); only the probe is guarded.
 */
export function browserStore(): KeyValueStore {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return new MemoryStore();
    const probe = "__evacup_probe__";
    ls.setItem(probe, "1");
    ls.removeItem(probe);
    return {
      get: (k) => ls.getItem(k),
      set: (k, v) => ls.setItem(k, v),
    };
  } catch {
    return new MemoryStore();
  }
}

/** A fresh in-memory store, used by tests and as a stand-in when nothing should persist. */
export function memoryStore(): KeyValueStore {
  return new MemoryStore();
}

/** Read and parse a JSON value; a missing key or invalid JSON gives `null`. */
export function readJson(store: KeyValueStore, key: string): unknown {
  const raw = store.get(key);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Read a stored boolean; anything that is not a JSON boolean gives `fallback`. */
export function readBoolean(store: KeyValueStore, key: string, fallback: boolean): boolean {
  const v = readJson(store, key);
  return typeof v === "boolean" ? v : fallback;
}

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

function storageWithFallback(storage: () => Storage | undefined) {
  // A rejected write (including removal) takes precedence over the stored value until
  // a later write to that key succeeds. The overlay lasts for the life of the page.
  const overlay = new Map<string, string | null>();
  return {
    get(key: string): string | null {
      if (overlay.has(key)) return overlay.get(key) ?? null;
      try {
        return storage()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null): void {
      try {
        const store = storage();
        if (store) {
          if (value === null) store.removeItem(key);
          else store.setItem(key, value);
          overlay.delete(key);
          return;
        }
      } catch {
        // Storage can reject writes even when reads still work.
      }
      overlay.set(key, value);
    },
  };
}

const localStore = storageWithFallback(() => globalThis.localStorage);

/** Device preferences with a shared in-memory fallback. */
export function browserStore(): KeyValueStore {
  return localStore;
}

/** Trip flags for this tab with an in-memory fallback. */
export const sessionStore = storageWithFallback(() => globalThis.sessionStorage);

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

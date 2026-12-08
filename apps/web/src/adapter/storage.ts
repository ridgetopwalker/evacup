/**
 * Browser-only storage. Nothing about users is sent to any server.
 * Falls back to memory when localStorage is unavailable (private mode, tests).
 */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

class MemoryStore implements KeyValueStore {
  private m = new Map<string, string>();
  get(key: string) {
    return this.m.has(key) ? (this.m.get(key) as string) : null;
  }
  set(key: string, value: string) {
    this.m.set(key, value);
  }
}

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

export function memoryStore(): KeyValueStore {
  return new MemoryStore();
}

export function readJson(store: KeyValueStore, key: string): unknown {
  const raw = store.get(key);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function readBoolean(store: KeyValueStore, key: string, fallback: boolean): boolean {
  const v = readJson(store, key);
  return typeof v === "boolean" ? v : fallback;
}

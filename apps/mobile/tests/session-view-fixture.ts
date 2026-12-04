import { createSessionViewStore } from "../src/store/session-view-store.js";

export function memorySessionViews(
  storage = new Map<string, string>(),
  setItem = async (key: string, value: string) => { storage.set(key, value); },
) {
  return createSessionViewStore({ getItem: async (key) => storage.get(key) ?? null, setItem });
}

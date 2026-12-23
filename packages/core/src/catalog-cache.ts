import type { Stock } from "./catalog.ts";
import { W3Error } from "./binance/client.ts";

// The part of @upstash/redis this needs.
export interface CatalogStore {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, options: { px: number } | { px: number; nx: true }): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

interface Snapshot {
  at: number;
  stocks: Stock[];
}

export const CATALOG_FRESH_MS = 5 * 60_000;
// Past this, showing an old price is worse than showing the error page.
export const CATALOG_USABLE_MS = 15 * 60_000;
const LOCK_MS = 30_000;
const POLL_MS = 400;
const RETRY_MS = 1_200;

const KEY = "catalog:v1";
const LOCK = "catalog:v1:lock";

export interface CatalogCacheOptions {
  load: () => Promise<Stock[]>;
  store: CatalogStore | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}

/**
 * Binance refuses most of several simultaneous catalogue loads, and every new server instance starts with an empty
 * memory. So instances share one copy, and only the one holding the lock fetches a new one.
 */
export function createCatalogCache({
  load,
  store,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}: CatalogCacheOptions) {
  let memory: Snapshot | null = null;
  let pending: Promise<Stock[]> | null = null;

  const younger = (s: Snapshot | null, ms: number): s is Snapshot => s !== null && now() - s.at < ms;

  async function loadWithRetry(): Promise<Stock[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await load();
      } catch (e) {
        if (attempt === 3 || (e instanceof W3Error && e.isRegionBlocked)) throw e;
        await sleep(RETRY_MS * attempt);
      }
    }
  }

  async function read(): Promise<Snapshot | null> {
    const shared = await store!.get<Snapshot>(KEY);
    if (shared && (!memory || shared.at > memory.at)) memory = shared;
    return memory;
  }

  async function loadAndShare(): Promise<Stock[]> {
    const at = now();
    const stocks = await loadWithRetry();
    memory = { at, stocks };
    await store?.set(KEY, memory, { px: CATALOG_USABLE_MS }).catch(() => {});
    return stocks;
  }

  async function refresh(): Promise<Stock[]> {
    if (!store) return loadAndShare();
    try {
      if (younger(await read(), CATALOG_FRESH_MS)) return memory!.stocks;
      const giveUp = now() + LOCK_MS;
      while (!(await store.set(LOCK, 1, { px: LOCK_MS, nx: true }))) {
        if (younger(memory, CATALOG_USABLE_MS)) return memory.stocks;
        if (now() > giveUp) break;
        await sleep(POLL_MS);
        if (younger(await read(), CATALOG_FRESH_MS)) return memory!.stocks;
      }
    } catch {
      // Redis is unreachable: each instance falls back to loading for itself.
      return loadAndShare();
    }
    try {
      // The previous holder may have finished between our last read and taking the lock.
      if (younger(await read().catch(() => null), CATALOG_FRESH_MS)) return memory!.stocks;
      return await loadAndShare();
    } finally {
      await store.del(LOCK).catch(() => {});
    }
  }

  return async function getCatalog(): Promise<Stock[]> {
    if (younger(memory, CATALOG_FRESH_MS)) return memory.stocks;
    pending ??= refresh()
      .catch((e) => {
        if (younger(memory, CATALOG_USABLE_MS)) return memory.stocks;
        throw e;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

import { describe, expect, it, vi } from "vitest";
import { CATALOG_FRESH_MS, CATALOG_USABLE_MS, createCatalogCache, type CatalogStore } from "../src/catalog-cache.ts";
import { W3Error } from "../src/binance/client.ts";
import type { Stock } from "../src/catalog.ts";

const stocks: Stock[] = [{ ticker: "AAPL", name: "Apple", logoUrl: null, tokens: [] }];
const limited = () => new W3Error(42900, "too many requests", "/price", 429);
const tick = () => new Promise((r) => setTimeout(r, 1));

function setup() {
  const data = new Map<string, unknown>();
  const clock = { t: 1_000_000 };
  const store: CatalogStore = {
    get: async <T>(k: string) => (data.get(k) as T) ?? null,
    set: async (k, v, o) => {
      if ("nx" in o && data.has(k)) return null;
      data.set(k, v);
      return "OK";
    },
    del: async (k) => data.delete(k),
  };
  let busy = false;
  // Like Binance: refuses anything that overlaps another load.
  const load = vi.fn(async () => {
    if (busy) throw limited();
    busy = true;
    await tick();
    await tick();
    busy = false;
    return stocks;
  });
  const instance = (s: CatalogStore | null = store, l = load) =>
    createCatalogCache({ load: l, store: s, now: () => clock.t, sleep: (ms) => ((clock.t += ms), tick()) });
  return { data, clock, store, load, instance };
}

describe("createCatalogCache", () => {
  it("loads once when many new instances start together", async () => {
    const { load, instance } = setup();
    const all = await Promise.all(Array.from({ length: 12 }, () => instance()()));
    expect(all.every((s) => s[0]?.ticker === "AAPL")).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("serves the last copy while another instance refreshes it, but not one that's too old", async () => {
    const { clock, data, load, instance } = setup();
    const get = instance();
    await get();
    data.set("catalog:v1:lock", 1);
    clock.t += CATALOG_FRESH_MS + 1;
    expect(await get()).toBe(stocks);
    expect(load).toHaveBeenCalledTimes(1);
    data.delete("catalog:v1:lock");
    clock.t += CATALOG_USABLE_MS;
    await get();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("retries a refusal, keeps the last copy if it persists, and fails once that copy is too old", async () => {
    const { clock, data, instance } = setup();
    const load = vi.fn(async () => stocks);
    const get = instance(undefined, load);
    await get();
    load.mockRejectedValueOnce(limited());
    clock.t += CATALOG_FRESH_MS + 1;
    await get();
    expect(load).toHaveBeenCalledTimes(3);
    load.mockRejectedValue(limited());
    clock.t += CATALOG_FRESH_MS + 1;
    expect(await get()).toBe(stocks);
    clock.t += CATALOG_USABLE_MS;
    await expect(get()).rejects.toThrow("42900");
    expect(data.has("catalog:v1:lock")).toBe(false);
  });

  it("still works when Redis is missing or down", async () => {
    const { instance } = setup();
    expect(await instance(null)()).toBe(stocks);
    const fail = async () => {
      throw new Error("down");
    };
    expect(await instance({ get: fail, set: fail, del: fail })()).toBe(stocks);
  });
});

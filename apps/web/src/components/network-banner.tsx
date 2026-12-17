"use client";

import { useCallback, useEffect, useState } from "react";

const RPC = "https://bsc-dataseed.bnbchain.org";
const BINANCE = "https://www.binance.com/favicon.ico";
const TIMEOUT_MS = 8000;
const DISMISS_KEY = "firstshare:network-banner-dismissed";

async function reachable(run: (signal: AbortSignal) => Promise<unknown>) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    await run(ctrl.signal);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Probes the two things a visitor's own browser needs, rather than guessing from the country: some internet
// providers block Binance and BNB Chain domains at DNS level, and a country list can't see that.
async function probe() {
  const [rpc, binance] = await Promise.all([
    reachable(async (signal) => {
      const res = await fetch(RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
        signal,
      });
      if (!res.ok) throw new Error(String(res.status));
    }),
    // no-cors gives an opaque response when the site answers and rejects only on a network failure.
    reachable((signal) => fetch(BINANCE, { mode: "no-cors", cache: "no-store", signal })),
  ]);
  return rpc && binance;
}

export function NetworkBanner() {
  const [blocked, setBlocked] = useState(false);
  const [checking, setChecking] = useState(false);

  const check = useCallback(async () => {
    setChecking(true);
    const ok = await probe();
    setBlocked(!ok);
    setChecking(false);
  }, []);

  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {}
    if (dismissed || !navigator.onLine) return;
    // Wait for the page to settle so the probe never competes with first paint.
    const t = setTimeout(check, 1500);
    return () => clearTimeout(t);
  }, [check]);

  if (!blocked) return null;

  const dismiss = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {}
    setBlocked(false);
  };

  return (
    <div role="status" className="border-b-[1.5px] border-ink bg-accent text-ink">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <p className="font-medium">
          Your internet connection can&apos;t reach Binance or BNB Chain, which Firstshare needs to show balances and
          buy. Some providers block them; turning on a VPN usually fixes it.
        </p>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={check}
            disabled={checking}
            className="rounded-full border-[1.5px] border-ink px-4 py-1.5 font-semibold disabled:opacity-60"
          >
            {checking ? "Checking…" : "Check again"}
          </button>
          <button type="button" onClick={dismiss} className="rounded-full px-3 py-1.5 font-semibold" aria-label="Dismiss">
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

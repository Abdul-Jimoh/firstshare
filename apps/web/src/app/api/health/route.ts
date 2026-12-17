import Anthropic from "@anthropic-ai/sdk";
import { clientFromEnv, rwaPlatforms, W3Error } from "@firstshare/core";
import { redis } from "@/lib/kv";

type Check = { ok: boolean; ms: number; error?: string };

async function timed(run: () => Promise<unknown>): Promise<Check> {
  const started = Date.now();
  try {
    await run();
    return { ok: true, ms: Date.now() - started };
  } catch (e) {
    // Status codes only: this endpoint is public, so provider error bodies stay out of it.
    const status = (e as { status?: number }).status;
    const code = e instanceof W3Error ? e.code : undefined;
    const error = code != null ? `code ${code}` : status ? `HTTP ${status}` : e instanceof Error ? e.name : "error";
    return { ok: false, ms: Date.now() - started, error };
  }
}

export async function GET() {
  const region = process.env.VERCEL_REGION ?? "local";
  let platforms: string[] = [];
  let regionBlocked = false;
  const [binance, kv, anthropic] = await Promise.all([
    timed(async () => {
      try {
        platforms = (await rwaPlatforms(clientFromEnv())).map((p) => p.platformId);
      } catch (e) {
        regionBlocked = e instanceof W3Error && e.isRegionBlocked;
        throw e;
      }
    }),
    timed(async () => {
      if (!redis) throw new Error("not configured");
      await redis.ping();
    }),
    // Listing models is free, so this proves the key works without spending anything.
    timed(() => new Anthropic().models.list({ limit: 1 })),
  ]);
  const ok = binance.ok && kv.ok && anthropic.ok;
  return Response.json(
    { ok, region, checks: { binance, kv, anthropic }, binance: { ms: binance.ms, platforms, regionBlocked } },
    { status: ok ? 200 : 503 },
  );
}

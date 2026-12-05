import { MaxxingDataError } from "@maxxing/wallet-sdk/data";
import { maxxingData } from "@/lib/server";

// GET /api/markets?chain=<chain id>: the networks the MAXXING Data API covers and trending tokens, read on the server
// with your app's secret. The browser only ever sees the result.
export async function GET(request: Request) {
  const chain = new URL(request.url).searchParams.get("chain") || undefined;
  try {
    const data = maxxingData();
    const [chains, tokens] = await Promise.all([data.chains(), data.tokens({ sort: "trending", origin: "all", chain, limit: 12 })]);
    return Response.json({ chains: chains.items, tokens: tokens.items });
  } catch (error) {
    if (error instanceof MaxxingDataError) return Response.json({ error: error.code }, { status: error.status });
    return Response.json({ error: error instanceof Error ? error.message : "FAILED" }, { status: 500 });
  }
}

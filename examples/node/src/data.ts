// npm run data: networks, trending tokens, prices and a price chart from the MAXXING Data API.
import { formatUsd, MaxxingDataError } from "@maxxing/wallet-sdk/data";
import { maxxingData } from "./maxxing.js";

const data = maxxingData();

try {
  // The networks the Data API covers. Pass a chain's id as `chain` to list only its tokens.
  const { items: chains } = await data.chains();
  console.log(`Networks (${chains.length}): ${chains.map(c => c.name ?? c.id).join(", ")}\n`);

  // Trending tokens on every network. Each token has an id ("<chainId>:<address>") you can pass back anywhere.
  const { items: tokens } = await data.tokens({ sort: "trending", origin: "all", limit: 10 });
  if (!tokens.length) { console.log("No tokens yet."); process.exit(0); }

  // Prices for many tokens at once (sent 25 per call for you).
  const prices = await data.prices(tokens.map(t => t.id));
  console.table(tokens.map((token, i) => ({
    token: token.symbol,
    network: chains.find(c => c.id === token.chainId)?.name ?? token.chainId,
    price: formatUsd(prices[i]?.priceUsd ?? token.priceUsd),
    "24h %": prices[i]?.change24hPct ?? token.change24hPct ?? "—",
    "market cap": formatUsd(prices[i]?.marketCapUsd ?? token.marketCapUsd, { compact: true }),
  })));

  // The first token's last day in hourly candles.
  const first = tokens[0]!;
  const { items: candles } = await data.candles(first.id, { interval: "1h", limit: 24 });
  const closes = candles.map(c => Number(c.close)).filter(Number.isFinite);
  if (closes.length) {
    console.log(`\n${first.symbol}, last ${closes.length} hours: low ${formatUsd(Math.min(...closes))}, high ${formatUsd(Math.max(...closes))}, now ${formatUsd(closes.at(-1)!)}`);
  } else {
    console.log(`\n${first.symbol}: no candles yet.`);
  }
} catch (error) {
  // Errors carry a stable code: RATE_LIMITED, MONTHLY_QUOTA_REACHED, API_KEY_INVALID, NOT_FOUND, …
  if (error instanceof MaxxingDataError) { console.error(`MAXXING Data API: ${error.code} (HTTP ${error.status})`); process.exit(1); }
  throw error;
}

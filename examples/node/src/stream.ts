// npm run stream: live prices and new-trade signals for the top trending tokens, over one connection. Ctrl+C stops.
import { formatUsd } from "@maxxing/wallet-sdk/data";
import { maxxingData } from "./maxxing.js";

const data = maxxingData();
const { items: tokens } = await data.tokens({ sort: "trending", origin: "all", limit: 5 });
if (!tokens.length) { console.log("No tokens yet."); process.exit(0); }
const symbol = new Map(tokens.map(t => [t.id, t.symbol]));
console.log(`Following ${tokens.map(t => t.symbol).join(", ")}…`);

// Up to 50 tokens per connection. It reconnects by itself and subscribes again.
const stop = data.subscribe(tokens.map(t => t.id), {
  onStatus: status => console.log(status === "live" ? "Connected." : "Reconnecting…"),
  onPrice: p => console.log(`${symbol.get(p.id)}: ${formatUsd(p.priceUsd)} (${p.change24hPct ?? "—"}% 24h)`),
  // A signal only: read the newest trades when you need them.
  onTrades: async id => {
    const { items } = await data.trades(id, { limit: 1 });
    const trade = items[0];
    if (trade) console.log(`${symbol.get(id)}: new ${trade.side} of ${formatUsd(trade.amountUsd)}`);
  },
});

process.on("SIGINT", () => { stop(); process.exit(0); });

"use client";
import { useEffect, useState } from "react";
import { formatUsd, usePrices } from "@maxxing/wallet-sdk/react";

type Chain = { id: string; name: string | null };
type Token = { id: string; symbol: string; name: string; imageUrl: string | null; priceUsd: string | null; change24hPct: string | null; marketCapUsd: string | null };

/** Trending tokens from this app's server route (/api/markets, which uses the secret), with live prices in the browser. */
export function Markets() {
  const [chain, setChain] = useState("");
  const [chains, setChains] = useState<Chain[]>([]);
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [error, setError] = useState("");
  // Live prices: the browser asks the MAXXING Data API itself, with the public app id from <MaxxingProvider>.
  const { prices } = usePrices((tokens ?? []).map(t => t.id));

  useEffect(() => {
    let current = true;
    setTokens(null); setError("");
    fetch(`/api/markets${chain ? `?chain=${encodeURIComponent(chain)}` : ""}`)
      .then(async response => {
        const answer = await response.json();
        if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`);
        if (current) { setChains(answer.chains); setTokens(answer.tokens); }
      })
      .catch(e => { if (current) setError(e instanceof Error ? e.message : String(e)); });
    return () => { current = false; };
  }, [chain]);

  return (
    <section className="card wide">
      <div className="row">
        <h2>Trending</h2>
        <select value={chain} onChange={e => setChain(e.target.value)} aria-label="Network">
          <option value="">Every network</option>
          {chains.map(c => <option key={c.id} value={c.id}>{c.name ?? c.id}</option>)}
        </select>
      </div>
      {error ? <p className="error">{error}</p> : !tokens ? <p className="muted">Loading…</p> : !tokens.length ? <p className="muted">No tokens here yet.</p> : (
        <table>
          <thead><tr><th>Token</th><th>Price</th><th>24h</th><th className="hide-sm">Market cap</th></tr></thead>
          <tbody>
            {tokens.map(token => {
              const price = prices[token.id];
              const change = Number(price?.change24hPct ?? token.change24hPct ?? 0);
              return (
                <tr key={token.id}>
                  <td><div className="token">{token.imageUrl ? <img src={token.imageUrl} alt="" /> : <span className="img" />}<div><b>{token.symbol}</b><small>{token.name}</small></div></div></td>
                  <td className="mono">{formatUsd(price?.priceUsd ?? token.priceUsd)}</td>
                  <td className={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{change.toFixed(2)}%</td>
                  <td className="hide-sm">{formatUsd(price?.marketCapUsd ?? token.marketCapUsd, { compact: true })}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

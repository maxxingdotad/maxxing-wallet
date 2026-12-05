import { useState } from "react";
import {
  ConnectButton, formatUnits, formatUsd, parseUnits, useBalance, useMaxxing, useMaxxingQuery, usePrices,
  TradeWidget, useSendTransaction, useSignMessage, useTransactionReceipt,
} from "@maxxing/wallet-sdk/react";

const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const errorText = (error: unknown) => error instanceof Error ? error.message : error ? String(error) : "";

export function App() {
  const { ready, connected } = useMaxxing();
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="page">
      <header className="top">
        <div className="brand"><span className="logo" />Your app</div>
        <ConnectButton signIn showBalance />
      </header>
      <main className="grid">
        {!ready ? <section className="card skeleton" /> : connected ? <><Account /><Sign /><Send /></> : <Welcome />}
        <Markets onPick={setPicked} picked={picked} />
      </main>
      <footer className="foot">Built with <code>@maxxing/wallet-sdk/react</code></footer>
    </div>
  );
}

function Welcome() {
  const { signIn } = useMaxxing();
  const [error, setError] = useState("");
  return (
    <section className="card hero">
      <h1>Wallet and market data in a few lines</h1>
      <p className="muted">Sign in with a social account or a MAXXING wallet. Then try a balance, a signature and a transaction, all from React hooks.</p>
      <button className="primary" onClick={() => signIn().catch(e => setError(errorText(e)))}>Sign in</button>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function Account() {
  const { user, connection, network, networks, switchChain } = useMaxxing();
  const native = useBalance();
  const [token, setToken] = useState("");
  const erc20 = useBalance({ token: /^0x[0-9a-fA-F]{40}$/.test(token) ? token : undefined });
  return (
    <section className="card">
      <h2>Account</h2>
      <dl>
        <dt>Signed in as</dt><dd>{user?.accounts[0] ? `${user.accounts[0].username ?? user.accounts[0].name} · ${user.accounts[0].provider}` : user ? "MAXXING wallet" : "—"}</dd>
        <dt>EVM address</dt><dd className="mono">{connection ? short(connection.evm) : "—"}</dd>
        {connection?.solana && <><dt>Solana address</dt><dd className="mono">{short(connection.solana)}</dd></>}
        <dt>Network</dt>
        <dd>
          <select value={network?.chainId} onChange={e => void switchChain(Number(e.target.value))}>
            {networks.map(n => <option key={n.chainId} value={n.chainId}>{n.name}</option>)}
          </select>
        </dd>
        <dt>Balance</dt>
        <dd className="big">{native.data ? `${native.data.formatted} ${native.data.symbol}` : native.error ? "Unavailable" : "…"}</dd>
      </dl>
      <label className="field">Any ERC-20 on this network
        <input placeholder="0x… token address" value={token} onChange={e => setToken(e.target.value.trim())} spellCheck={false} />
      </label>
      {token && (erc20.data ? <p className="pill">{erc20.data.formatted} {erc20.data.symbol || "tokens"}</p> : erc20.error ? <p className="error">{errorText(erc20.error)}</p> : null)}
    </section>
  );
}

function Sign() {
  const [message, setMessage] = useState("Hello from my app");
  const { signMessage, data: signature, error, pending } = useSignMessage();
  return (
    <section className="card">
      <h2>Sign a message</h2>
      <p className="muted">Proves the user owns the address. Free, nothing goes on chain.</p>
      <textarea value={message} onChange={e => setMessage(e.target.value)} rows={3} />
      <button className="primary" disabled={pending || !message} onClick={() => void signMessage(message).catch(() => {})}>{pending ? "Waiting for the wallet…" : "Sign"}</button>
      {signature && <p className="mono result">{short(signature)}<button className="link" onClick={() => void navigator.clipboard?.writeText(signature)}>Copy</button></p>}
      {error ? <p className="error">{errorText(error)}</p> : null}
    </section>
  );
}

function Send() {
  const { connection, network } = useMaxxing();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("0");
  const { sendTransaction, data: hash, error, pending, reset } = useSendTransaction();
  const receipt = useTransactionReceipt(hash);
  let value: bigint | null = null;
  try { value = parseUnits(amount || "0", 18); } catch { value = null; }
  const recipient = to || connection?.evm || "";
  return (
    <section className="card">
      <h2>Send {network?.nativeSymbol}</h2>
      <p className="muted">The wallet shows the exact transaction before the user approves. Leave the address empty to send to yourself.</p>
      <label className="field">To<input placeholder={connection?.evm} value={to} onChange={e => { setTo(e.target.value.trim()); reset(); }} spellCheck={false} /></label>
      <label className="field">Amount<input inputMode="decimal" value={amount} onChange={e => { setAmount(e.target.value); reset(); }} /></label>
      <button className="primary" disabled={pending || value === null || !recipient} onClick={() => void sendTransaction({ to: recipient, value: value! }).catch(() => {})}>
        {pending ? "Waiting for the wallet…" : `Send ${value !== null ? formatUnits(value) : "?"} ${network?.nativeSymbol ?? ""}`}
      </button>
      {hash && (
        <p className="result">
          <span className={`dot ${receipt.data ? receipt.data.status : "pending"}`} />
          {receipt.data ? (receipt.data.status === "success" ? `Confirmed in block ${receipt.data.blockNumber}` : "Reverted") : "Pending…"}
          {network?.explorerUrl && <a href={`${network.explorerUrl.replace(/\/$/, "")}/tx/${hash}`} target="_blank" rel="noreferrer">View</a>}
        </p>
      )}
      {error ? <p className="error">{errorText(error)}</p> : null}
    </section>
  );
}

function Markets({ onPick, picked }: { onPick: (id: string) => void; picked: string | null }) {
  const trending = useMaxxingQuery("trending", data => data.tokens({ sort: "trending", limit: 8 }), 60_000);
  const tokens = trending.data?.items ?? [];
  const selected = picked ?? tokens[0]?.id ?? null;
  const { prices } = usePrices(tokens.map(t => t.id));
  return (
    <>
    <section className="card trade">
      <h2>Trade</h2>
      <p className="muted">The trade widget: your users buy and sell from their own wallet, and your app earns a share of the fee on the trades it brings.</p>
      {selected ? <TradeWidget token={selected} theme={{ mode: "dark", accent: "#8B5CF6", accentText: "#ffffff", background: "#14141c", surface: "#1d1d29", border: "#26263a" }} /> : <p className="muted">Loading…</p>}
    </section>
    <section className="card wide">
      <div className="row"><h2>Trending</h2><span className="live"><span className="dot success" />Live</span></div>
      {trending.error ? <p className="error">{errorText(trending.error)}</p> : !tokens.length ? <p className="muted">Loading…</p> : (
        <table>
          <thead><tr><th>Token</th><th>Price</th><th>24h</th><th className="hide-sm">Market cap</th></tr></thead>
          <tbody>
            {tokens.map(token => {
              const price = prices[token.id];
              const change = Number(price?.change24hPct ?? token.change24hPct ?? 0);
              return (
                <tr key={token.id} className={token.id === selected ? "picked" : undefined} onClick={() => onPick(token.id)}>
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
      <p className="muted small">Click a token to trade it.</p>
    </section>
    </>
  );
}

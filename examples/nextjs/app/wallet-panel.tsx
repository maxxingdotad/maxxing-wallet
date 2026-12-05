"use client";
import { useState } from "react";
import { useMaxxing, useSignMessage } from "@maxxing/wallet-sdk/react";

const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const errorText = (error: unknown) => (error instanceof Error ? error.message : error ? String(error) : "");

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`);
  return answer as T;
}

export function WalletPanel() {
  const { ready, connected, connection, network, signIn } = useMaxxing();
  const [error, setError] = useState("");
  if (!ready) return <section className="card skeleton" />;
  if (!connected || !connection) {
    return (
      <section className="card hero">
        <h1>Wallet sign-in, checked on your server</h1>
        <p className="muted">Sign in with a social account or a MAXXING wallet. Then prove the address to this app&apos;s server with a signed message, or check the identity token there.</p>
        <button className="primary" onClick={() => signIn().catch(e => setError(errorText(e)))}>Sign in</button>
        {error && <p className="error">{error}</p>}
      </section>
    );
  }
  return (
    <>
      <section className="card">
        <h2>Account</h2>
        <dl>
          <dt>EVM address</dt><dd className="mono">{short(connection.evm)}</dd>
          {connection.solana && <><dt>Solana address</dt><dd className="mono">{short(connection.solana)}</dd></>}
          <dt>Network</dt><dd>{network?.name ?? "—"}</dd>
        </dl>
      </section>
      <SignInWithEthereum address={connection.evm} chainId={network?.chainId ?? null} />
      <IdentityCheck />
    </>
  );
}

/** Sign-In with Ethereum: the server writes the message, the wallet signs it, the server verifies it. */
function SignInWithEthereum({ address, chainId }: { address: string; chainId: number | null }) {
  const [challenge, setChallenge] = useState<{ nonce: string; message: string } | null>(null);
  const [verified, setVerified] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { signMessage, pending } = useSignMessage();

  // Two clicks: browsers open the wallet window only from a click, so the message is fetched first.
  const getMessage = async () => {
    setError(""); setVerified(null);
    try { setChallenge(await post("/api/auth/nonce", { address, chainId })); } catch (e) { setError(errorText(e)); }
  };
  const signAndVerify = async () => {
    if (!challenge) return;
    setError("");
    try {
      const signature = await signMessage(challenge.message);
      const result = await post<{ address: string }>("/api/auth/verify", { nonce: challenge.nonce, signature });
      setVerified(result.address);
    } catch (e) { setError(errorText(e)); } finally { setChallenge(null); }
  };

  return (
    <section className="card">
      <h2>Prove the address to your server</h2>
      <p className="muted">The server writes a one-time message for this site, the wallet window shows it, and the server checks the signature with <code>verifySignIn</code>.</p>
      {challenge ? (
        <>
          <pre className="message">{challenge.message}</pre>
          <button className="primary" disabled={pending} onClick={() => void signAndVerify()}>{pending ? "Waiting for the wallet…" : "Sign and verify"}</button>
        </>
      ) : (
        <button className="primary" disabled={chainId === null} onClick={() => void getMessage()}>Get sign-in message</button>
      )}
      {verified && <p className="result"><span className="dot success" />Verified on the server: <span className="mono">{short(verified)}</span></p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/** The identity token from signIn(), checked on the server with verifyIdentityToken. */
function IdentityCheck() {
  const { identityToken, signIn } = useMaxxing();
  const [user, setUser] = useState<{ id: string; accounts: { provider: string; username: string | null }[] } | null>(null);
  const [error, setError] = useState("");
  const check = async () => {
    setError("");
    try { setUser(await post("/api/auth/identity", { token: identityToken })); } catch (e) { setError(errorText(e)); }
  };
  return (
    <section className="card">
      <h2>Check the identity token</h2>
      <p className="muted">After <code>signIn()</code> the browser holds a token signed by MAXXING for your app. The server checks it and learns who signed in.</p>
      {identityToken
        ? <button className="primary" onClick={() => void check()}>Check on the server</button>
        : <button className="primary" onClick={() => signIn().catch(e => setError(errorText(e)))}>Sign in for a token</button>}
      {user && (
        <dl>
          <dt>User id</dt><dd className="mono">{user.id}</dd>
          <dt>Signed in with</dt><dd>{user.accounts.length ? user.accounts.map(a => `${a.username ?? "—"} · ${a.provider}`).join(", ") : "MAXXING wallet"}</dd>
        </dl>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

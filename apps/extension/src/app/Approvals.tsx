import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { formatUnits } from "viem";
import { ChainLogo, TokenLogo } from "../ui/logos";
import { short, usd } from "../ui/parts";
import { Busy, PageHead, message } from "./kit";
import { NetworkButton, NetworkSheet } from "./Assets";
import { approvals, readApprovals, revokeCall, type LiveApproval } from "../lib/approvals";
import { shownNetworks } from "../lib/balances";
import type { Network } from "../lib/chains";
import { draftEvmCall, draftSolRevoke, maxFeeOf, sendEvm, sendSolCall, type EvmDraft, type SolCallDraft } from "../lib/send";
import { checkedRevoke, coverageOf, groupByRisk, reasonsText, riskTitle, settledScan, type Coverage, type ScannedApproval } from "../lib/safety";
import { price } from "../lib/market";
import { settings as settingsStore, type Settings } from "../lib/store";

/** One approval to take back, as the review shows it, whichever list it came from. */
type Target = { networkId: string; token: string; symbol: string; spender: string; spenderName: string; account?: string };
/** The review of a revoke: the drafted EVM transaction or Solana revoke, its fee, or why it couldn't be drafted. */
type Revoking = { item: Target; draft: EvmDraft | null; sol: SolCallDraft | null; feeUsd: number | null; error: string };
/** A scanned approval with the network it is on. */
type Scanned = ScannedApproval & { network: Network };

const sameKey = (networkId: string, token: string, spender: string) => `${networkId}:${token.toLowerCase()}:${spender.toLowerCase()}`;
/** A scanned approval's amount for reading: "Unlimited", the amount in the token, or nothing when it isn't known. */
function scannedAmount(a: ScannedApproval): string {
  if (a.unlimited) return "Unlimited";
  try { return a.allowanceRaw && a.decimals !== null ? `${Number(formatUnits(BigInt(a.allowanceRaw), a.decimals)).toLocaleString("en-US", { maximumSignificantDigits: 8 })} ${a.symbol ?? ""}`.trim() : ""; }
  catch { return ""; }
}

/**
 * Token approvals of this wallet, still open on chain: who may spend what, and a way to take each back. Two lists:
 * - MAXXING's approval scanner (when it is on): every open approval of this address on each network, from any app or wallet,
 *   grouped by risk with the reasons in words.
 * - The approvals this wallet signed itself, read from each chain (the scanner's ones aren't repeated).
 * Revoking builds approve(spender, 0) (or ends a collection's access, or a Solana delegate's), shown in the same review as any send
 * before it is signed. A scanner's revoke is used only when the wallet reads it as exactly that revoke (lib/safety.ts checkedRevoke).
 */
export function ApprovalsView({ account, onBack, toast }: { account: { evm: string; solana: string }; onBack: () => void; toast: (t: string) => void }) {
  const [prefs, setPrefs] = useState<Settings | null>(null);
  const [live, setLive] = useState<LiveApproval[] | null>(null);
  // What the scanner gave: the approvals, and each network it was asked about with what it could read there (lib/safety.ts coverageOf).
  const [scanned, setScanned] = useState<{ items: Scanned[]; answered: Set<string>; networks: { network: Network; coverage: Coverage }[] } | null>(null);
  const [picking, setPicking] = useState(false);
  const [revoking, setRevoking] = useState<Revoking | null>(null);
  const [busy, setBusy] = useState("");
  const load = useCallback(async (fresh = false) => {
    setLive(null); setScanned(null);
    const s = await settingsStore.read(); setPrefs(s);
    const shown = shownNetworks(s.showTestnets, s.network);
    const evm = shown.filter(n => n.family === "EVM");
    const ids = new Set(evm.map(n => n.networkId));
    // The scanner, per network it may know (the registry's; never a network the user added), next to the wallet's own list.
    const asking = shown.filter(n => !n.custom);
    const [mine, scans] = await Promise.all([
      readApprovals(account.evm, (await approvals.all()).filter(r => ids.has(r.networkId)), evm),
      // A network still being scanned when the API answered is asked once more (settledScan), then shown as it is.
      Promise.all(asking.map(async network => ({ network, scan: await settledScan(network.networkId, network.family === "SOLANA" ? account.solana : account.evm, fresh) }))),
    ]);
    const items: Scanned[] = [], answered = new Set<string>(), networks: { network: Network; coverage: Coverage }[] = [];
    for (const { network, scan } of scans) {
      if (scan === "off") continue;
      const coverage = coverageOf(scan);
      networks.push({ network, coverage });
      if (coverage === "unchecked") continue;
      answered.add(network.networkId);
      for (const item of scan!.items) items.push({ ...item, network });
    }
    setScanned({ items, answered, networks });
    setLive(mine);
  }, [account.evm, account.solana]);
  useEffect(() => { void load(); }, [load]);
  const networkOf = (id: string) => shownNetworks(true).find(n => n.networkId === id);

  /** Drafts the revoke and its fee for the review. */
  const review = async (item: Target, build: (network: Network) => Promise<{ draft: EvmDraft | null; sol: SolCallDraft | null }>) => {
    const network = networkOf(item.networkId);
    if (!network) return;
    setRevoking({ item, draft: null, sol: null, feeUsd: null, error: "" });
    try {
      const { draft, sol } = await build(network);
      setRevoking({ item, draft, sol, feeUsd: null, error: "" });
      const fee = draft ? Number(formatUnits(maxFeeOf(draft.transaction as { gas?: bigint; maxFeePerGas?: bigint; gasPrice?: bigint }), 18)) : Number(formatUnits(sol!.fee, 9));
      void price(network.networkId, null).then(p => setRevoking(r => r && r.draft === draft && r.sol === sol ? { ...r, feeUsd: p.priceUsd === null ? null : fee * p.priceUsd } : r));
    } catch (e) { setRevoking({ item, draft: null, sol: null, feeUsd: null, error: message(e) }); }
  };
  const startRevoke = (item: LiveApproval) => review({ networkId: item.networkId, token: item.token, symbol: item.symbol, spender: item.spender, spenderName: short(item.spender) }, async network => {
    const call = revokeCall(item);
    return { draft: await draftEvmCall({ network, from: account.evm, call: { to: call.to, value: 0n, data: call.data } }), sol: null };
  });
  const startScannedRevoke = (item: Scanned) => {
    const solana = item.network.family === "SOLANA";
    const checked = checkedRevoke(item, solana ? account.solana : account.evm);
    const symbol = item.symbol ?? "token", spenderName = item.spenderLabel ?? short(item.spender);
    const target: Target = { networkId: item.network.networkId, token: item.token, symbol, spender: item.spender, spenderName, ...(checked?.kind === "solana" ? { account: checked.account } : {}) };
    if (!checked) { setRevoking({ item: target, draft: null, sol: null, feeUsd: null, error: "The wallet can't read this revoke as a plain revoke, so it won't sign it. You can take this approval back from the app that asked for it." }); return; }
    return review(target, async network => checked.kind === "evm"
      ? { draft: await draftEvmCall({ network, from: account.evm, call: { to: checked.to, value: 0n, data: checked.data } }), sol: null }
      : { draft: null, sol: await draftSolRevoke({ network, owner: checked.owner, account: checked.account, programId: checked.programId, text: `Revoked ${spenderName}'s access to your ${symbol}` }) });
  };

  if (busy) return <div className="popup"><div className="backdrop" /><PageHead title="Revoke" /><Busy text={busy} /></div>;
  if (revoking) {
    const { item, draft, sol, feeUsd, error } = revoking, network = networkOf(item.networkId);
    const ready = draft ?? sol;
    return <div className="popup"><div className="backdrop" />
      <PageHead title="Revoke" onBack={() => setRevoking(null)} />
      <div className="scroll stack" style={{ paddingBottom: 130 }} data-testid="revoke-review">
        <h1 className="ask-title" style={{ margin: "4px 2px 0" }}>{draft?.summary.tokenCall?.text ?? `Remove ${item.spenderName}'s access to your ${item.symbol}`}</h1>
        <p className="ask-sub" style={{ margin: "0 2px" }}>On {network?.name}. After this, {item.spenderName} can't spend your {item.symbol} until you approve it again.</p>
        <div className="card facts">
          <div className="fact"><span>Token</span><b className="num">{item.symbol} · {short(item.token)}</b></div>
          <div className="fact"><span>Spender</span><b className="num">{short(item.spender)}</b></div>
          {item.account && <div className="fact"><span>Token account</span><b className="num">{short(item.account)}</b></div>}
          {draft && <div className="fact"><span>Network fee, at most</span><b>{draft.summary.maxFee ?? "—"}{feeUsd !== null && <span className="muted" style={{ fontSize: 12 }}> ≈ {feeUsd < 0.01 ? "< $0.01" : usd(feeUsd)}</span>}</b></div>}
          {sol && <div className="fact"><span>Network fee</span><b>{formatUnits(sol.fee, 9)} {network?.nativeSymbol ?? "SOL"}{feeUsd !== null && <span className="muted" style={{ fontSize: 12 }}> ≈ {feeUsd < 0.01 ? "< $0.01" : usd(feeUsd)}</span>}</b></div>}
        </div>
        {!ready && !error && <Busy text="Preparing…" />}
        {error && <div className="alert danger" role="alert">{error}</div>}
      </div>
      <div className="footer" style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}><div className="btn-row">
        <button type="button" className="btn secondary" onClick={() => setRevoking(null)}>Back</button>
        <button type="button" className="btn primary" disabled={!ready} onClick={async () => {
          setBusy("Signing and sending…");
          try {
            if (draft) await sendEvm(draft); else await sendSolCall(sol!, account.solana);
            toast("Revoke sent. It disappears here once confirmed."); setRevoking(null); void load(true);
          }
          catch (e) { setRevoking({ ...revoking, error: message(e) }); }
          finally { setBusy(""); }
        }}>Confirm revoke</button>
      </div></div>
    </div>;
  }

  // The wallet's own list, without what the scanner already shows for a network it answered.
  const covered = new Set((scanned?.items ?? []).map(a => sameKey(a.network.networkId, a.token, a.spender)));
  const mine = (live ?? []).filter(a => !(scanned?.answered.has(a.networkId) && covered.has(sameKey(a.networkId, a.token, a.spender))));
  const groups = new Map<string, LiveApproval[]>();
  for (const a of mine) groups.set(a.networkId, [...(groups.get(a.networkId) ?? []), a]);
  const loading = !live || !scanned;
  const scannerOn = !!scanned && scanned.networks.length > 0;
  // What this wallet gave itself on the networks the scanner could not read: listed below, or there is none to list.
  const mineUnscanned = mine.filter(a => !scanned?.answered.has(a.networkId)).length;
  const mineScanned = mine.length - mineUnscanned;
  const namesWith = (coverage: Coverage) => (scanned?.networks ?? []).filter(n => n.coverage === coverage).map(n => n.network.name);
  const recent = namesWith("recent"), unchecked = namesWith("unchecked");
  // The scanner is on but no network could be read: no "nothing found" here, since nothing was looked at.
  const noneChecked = scannerOn && scanned!.answered.size === 0;
  return <div className="popup"><div className="backdrop" />
    <PageHead title="Approvals" onBack={onBack} right={prefs && <NetworkButton selected={prefs.network} onOpen={() => setPicking(true)} />} />
    <div className="scroll" data-testid="approvals">
      <p className="receive-note" style={{ margin: "0 4px 10px" }}>Who may spend your tokens, still open on chain. Take back any you don't use.</p>
      {loading ? <Busy text="Reading approvals from the networks…" /> : <>
        {scannerOn && <section data-testid="approval-scan">
          {noneChecked && <div className="card empty" role="status" data-testid="approvals-unchecked"><AlertTriangle size={22} style={{ display: "block", margin: "0 auto 8px", color: "var(--muted)" }} />
            Couldn't check any network right now, so approvals given from other apps or wallets can't be listed yet.
            <button type="button" className="btn secondary" style={{ display: "block", margin: "10px auto 0" }} onClick={() => void load()}>Try again</button></div>}
          {scanned!.items.length === 0 && mineScanned === 0 && !noneChecked && <div className="card empty" data-testid="approvals-empty"><ShieldCheck size={22} style={{ display: "block", margin: "0 auto 8px", color: "var(--muted)" }} />{recent.length || unchecked.length ? "No open approvals found on the networks checked." : "No open approvals found."} When you let an app spend a token, it shows here and you can take it back.</div>}
          {groupByRisk(scanned!.items).map(group => <div key={group.risk} className="risk-group" data-risk={group.risk}>
            <div className={`day-head ${group.risk.toLowerCase()}`}>{riskTitle(group.risk)}</div>
            <div className="card rows">{group.items.map(a => {
              const amount = scannedAmount(a), reasons = reasonsText(a.reasons);
              return <div key={`${a.network.networkId}:${a.token}:${a.spender}`} className="row approval-row" data-testid="scanned-approval">
                <span className="token-stack"><TokenLogo symbol={a.symbol ?? "?"} size={32} /></span>
                <div className="main"><b>{a.symbol ?? short(a.token)} {a.unlimited && <span className="tag warn"><AlertTriangle size={11} /> Unlimited</span>}</b>
                  <small className="num">{amount && !a.unlimited ? `${amount} · ` : ""}to {a.spenderLabel ?? short(a.spender)} · {a.network.name}</small>
                  {reasons.map((r, i) => <small key={i} className="approval-reasons">{r}</small>)}</div>
                {a.revoke && <button type="button" className="chip" onClick={() => void startScannedRevoke(a)}>Revoke</button>}
              </div>;
            })}</div>
          </div>)}
          {!noneChecked && (recent.length > 0 || unchecked.length > 0) && <div className="receive-note" style={{ margin: "8px 4px 0" }} data-testid="approval-coverage">
            {recent.length > 0 && <p data-coverage="recent" style={{ margin: 0 }}>Recent activity only on {recent.join(", ")}: older approvals there may be missing.</p>}
            {unchecked.length > 0 && <p data-coverage="unchecked" style={{ margin: recent.length ? "4px 0 0" : 0 }}>Couldn't check {unchecked.join(", ")} right now. {mineUnscanned > 0 ? "Approvals this wallet gave there are listed below." : "This wallet has given none there itself; approvals given from elsewhere show once it can be checked."}</p>}
          </div>}
          {noneChecked && mineUnscanned > 0 && <p className="receive-note" style={{ margin: "8px 4px 0" }}>Approvals this wallet gave itself are listed below.</p>}
        </section>}
        {mine.length > 0 && <>
          {scannerOn && <div className="day-head" style={{ marginTop: 16 }}>Given from this wallet</div>}
          {[...groups].map(([id, items]) => {
            const network = networkOf(id);
            return <section key={id}>
              <div className="day-head" style={{ display: "flex", alignItems: "center", gap: 6 }}>{network && <ChainLogo networkId={id} name={network.name} size={14} />}{network?.name ?? id}</div>
              <div className="card rows">{items.map(a => <div key={`${a.token}:${a.spender}:${a.kind}`} className="row approval-row">
                <span className="token-stack"><TokenLogo symbol={a.symbol} size={32} verified={a.verified} /></span>
                <div className="main"><b>{a.symbol} {a.unlimited && <span className="tag warn"><AlertTriangle size={11} /> {a.kind === "collection" ? "All items" : "Unlimited"}</span>}</b>
                  <small className="num">{a.unlimited ? "" : `${a.amount} · `}to {short(a.spender)}{a.origin ? ` · ${a.origin.replace(/^https?:\/\//, "")}` : ""}</small></div>
                <button type="button" className="chip" onClick={() => void startRevoke(a)}>Revoke</button>
              </div>)}</div>
            </section>;
          })}
        </>}
        {!scannerOn && mine.length === 0 && <div className="card empty"><ShieldCheck size={22} style={{ display: "block", margin: "0 auto 8px", color: "var(--muted)" }} />No open approvals. When you let an app spend a token, it shows here and you can take it back.</div>}
      </>}
    </div>
    {picking && prefs && <NetworkSheet selected={prefs.network} showTestnets={prefs.showTestnets} onClose={() => setPicking(false)}
      onPick={async networkId => { setPicking(false); await settingsStore.write({ network: networkId }); void load(); }} />}
  </div>;
}

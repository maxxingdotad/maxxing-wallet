/**
 * "Your wallet" in the wallet window: what a partner's user holds and how to receive, without leaving the app's site. Opened by
 * the SDK's `openWallet()` for a wallet already connected to that app. Read-only: balances come from MAXXING's portfolio read
 * (every chain it covers, tokens included), the addresses can be copied or scanned, and nothing here signs anything.
 */
import { encode } from "uqr";
import { API_URL } from "../registry";
import { getChain } from "@maxxing/wallet-core/chains";
import { h, type Child } from "./signin-view";
import { chainsToWatch } from "./live";

import type { PnlPosition, PnlSummary, WalletPortfolio } from "@maxxing/wallet-sdk";

/** `token`: the token's address (lowercase on EVM), to match its PnL. */
export type Holding = { chainId: string; symbol: string | null; name: string | null; imageUrl: string | null; amount: string; valueUsd: string | null; native: boolean; token?: string };
export type Portfolio = { totalUsd: string | null; holdings: Holding[]; complete: boolean };
/** Profit and loss for both addresses: the totals together, and each position by `chainId|token`. */
export type WalletPnl = { totalPnlUsd: number | null; pnlPct: number | null; positions: Map<string, PnlPosition> };

const SVG = "http://www.w3.org/2000/svg";

/** An address as a QR code (error correction M, a 2-module quiet zone), drawn as one SVG path. */
export function qrSvg(value: string, size = 168) {
  const { size: modules, data } = encode(value, { ecc: "M", border: 2 });
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${modules} ${modules}`);
  svg.setAttribute("width", String(size)); svg.setAttribute("height", String(size));
  svg.setAttribute("shape-rendering", "crispEdges"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "QR code of the address");
  const back = document.createElementNS(SVG, "rect");
  back.setAttribute("width", String(modules)); back.setAttribute("height", String(modules)); back.setAttribute("fill", "#FFFFFF");
  let d = "";
  data.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x} ${y}h1v1h-1z`; }));
  const marks = document.createElementNS(SVG, "path");
  marks.setAttribute("d", d); marks.setAttribute("fill", "#0C0D0F");
  svg.append(back, marks);
  return svg;
}

/** Turns raw base units into a short decimal ("1.2345", "<0.0001"). */
export function shortAmount(raw: string, decimals: number) {
  if (!/^\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 77) return "—";
  const text = raw.padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals), fraction = decimals ? text.slice(-decimals) : "";
  const shown = fraction.slice(0, 4).replace(/0+$/, "");
  if (whole === "0" && !shown && /[1-9]/.test(fraction)) return "<0.0001";
  return `${BigInt(whole).toLocaleString("en-US")}${shown ? `.${shown}` : ""}`;
}

const usd = (value: string | null) => value === null || !Number.isFinite(Number(value)) ? null : Number(value).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Number(value) < 1 ? 4 : 2 });

/** Both addresses' holdings from MAXXING's portfolio read, largest value first. Spam is already left out by the API. */
export async function readPortfolio(wallet: { evm: string; solana: string }, fetcher: typeof fetch = fetch): Promise<Portfolio> {
  const one = async (address: string) => {
    const response = await fetcher(`${API_URL}/v1/wallet-apps/portfolio/${encodeURIComponent(address)}`, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    return await response.json() as { available?: boolean; holdings?: { items?: Record<string, unknown>[] } | null };
  };
  const answers = await Promise.allSettled([one(wallet.evm), one(wallet.solana)]);
  const holdings: Holding[] = [];
  let complete = true;
  for (const answer of answers) {
    if (answer.status !== "fulfilled" || !answer.value.available) { complete = false; continue; }
    // The API's portfolio rows (lib/own-portfolio.ts): chainId, token, symbol, name, imageUrl, balanceRaw, decimals, balanceUsd.
    for (const item of answer.value.holdings?.items ?? []) {
      const raw = String(item.balanceRaw ?? ""), token = String(item.token ?? "");
      if (!/^\d+$/.test(raw) || typeof item.decimals !== "number") continue;
      holdings.push({
        chainId: String(item.chainId ?? ""), symbol: typeof item.symbol === "string" ? item.symbol.slice(0, 16) : null,
        name: typeof item.name === "string" ? item.name.slice(0, 40) : null,
        imageUrl: typeof item.imageUrl === "string" && /^https:\/\//.test(item.imageUrl) ? item.imageUrl : null,
        amount: shortAmount(raw, item.decimals), valueUsd: item.balanceUsd == null ? null : String(item.balanceUsd),
        native: /^(0x0{40}|native)$/i.test(token) || token === "So11111111111111111111111111111111111111112",
        token: token.startsWith("0x") ? token.toLowerCase() : token,
      });
    }
  }
  holdings.sort((a, b) => Number(b.valueUsd ?? 0) - Number(a.valueUsd ?? 0));
  const total = holdings.reduce((sum, item) => sum + (item.valueUsd ? Number(item.valueUsd) : 0), 0);
  return { totalUsd: holdings.length ? total.toFixed(2) : complete ? "0.00" : null, holdings, complete };
}

const pnlKey = (chainId: string, token: string) => `${chainId}|${token.toLowerCase()}`;
const num = (value: string | number | null | undefined) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);

/**
 * Profit and loss from MAXXING's wallet portfolio (GET /v1/wallets/:address/portfolio, read as the wallet surface): open
 * positions with cost basis and PnL. Null when there is none to show: switched off (403 DATA_PRODUCT_OFF), or not answered. Never
 * in the way of the balances, which show without it.
 */
export async function readPnl(wallet: { evm: string; solana: string }, fetcher: typeof fetch = fetch): Promise<WalletPnl | null> {
  const one = async (address: string): Promise<WalletPortfolio | null> => {
    try {
      const response = await fetcher(`${API_URL}/v1/wallets/${encodeURIComponent(address)}/portfolio?state=open&sort=value`, { credentials: "omit", referrerPolicy: "no-referrer", headers: { "x-maxxing-surface": "wallet" } });
      if (!response.ok) return null;
      const body = await response.json() as Partial<WalletPortfolio>;
      return body && typeof body.summary === "object" && body.summary && Array.isArray(body.items) ? body as WalletPortfolio : null;
    } catch { return null; }
  };
  const answers = (await Promise.all([one(wallet.evm), one(wallet.solana)])).filter((a): a is WalletPortfolio => a !== null);
  if (!answers.length) return null;
  const positions = new Map<string, PnlPosition>();
  for (const answer of answers) for (const p of answer.items) if (p?.token?.chainId && p.token.address) positions.set(pnlKey(p.token.chainId, p.token.address), p);
  return { ...combinePnl(answers.map(a => a.summary)), positions };
}

/** Both addresses' totals as one: PnL adds up; the percentage is the total PnL over what both put in. */
function combinePnl(summaries: PnlSummary[]): { totalPnlUsd: number | null; pnlPct: number | null } {
  const priced = summaries.filter(s => num(s.totalPnlUsd) !== null);
  if (!priced.length) return { totalPnlUsd: null, pnlPct: null };
  let pnl = 0, invested = 0;
  for (const s of priced) {
    const total = num(s.totalPnlUsd)!;
    pnl += total;
    // What was put in: the API's own (total PnL over its percentage), else what was bought.
    invested += s.pnlPct ? total / (s.pnlPct / 100) : num(s.boughtUsd) ?? 0;
  }
  return { totalPnlUsd: pnl, pnlPct: invested > 0 ? (pnl / invested) * 100 : null };
}

/** "+$12.34" / "−$5.00". */
const signedUsd = (value: number) => `${value >= 0 ? "+" : "−"}${usd(String(Math.abs(value))) ?? "—"}`;
const signedPct = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%`;
/** A per-token price: cents for dollars, significant digits for a fraction of a cent. */
const priceUsd = (value: number) => value >= 0.01 ? usd(String(value)) ?? "—" : `$${value.toLocaleString("en-US", { maximumSignificantDigits: 4, useGrouping: false })}`;
/** "3d 4h", "5h 12m", "8m": how long a position has been held. */
export function heldFor(seconds: number) {
  const m = Math.floor(seconds / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d >= 1 ? `${d}d${h % 24 ? ` ${h % 24}h` : ""}` : h >= 1 ? `${h}h${m % 60 ? ` ${m % 60}m` : ""}` : `${Math.max(1, m)}m`;
}
const pnlClass = (value: number) => `pnl ${value >= 0 ? "up" : "down"}`;

function copyButton(text: string, label: string) {
  const button = h("button", { type: "button", className: "secondary small", onClick: async () => {
    try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; setTimeout(() => { button.textContent = "Copy"; }, 1500); }
    catch { button.textContent = "Select and copy"; }
  }, "aria-label": `Copy ${label}` }, "Copy");
  return button;
}

/** One address: its network family, the address in full (selectable), Copy, and a QR code on demand. */
function receiveRow(label: string, detail: string, address: string) {
  const qr = h("div", { className: "qr", hidden: true }, qrSvg(address));
  const toggle = h("button", { type: "button", className: "secondary small", "aria-expanded": "false", onClick: () => {
    qr.hidden = !qr.hidden; toggle.setAttribute("aria-expanded", String(!qr.hidden)); toggle.textContent = qr.hidden ? "QR" : "Hide QR";
  } }, "QR");
  return h("section", { className: "receive" },
    h("div", { className: "receive-head" }, h("div", {}, h("strong", {}, label), h("small", { className: "note" }, detail)), h("div", { className: "receive-actions" }, copyButton(address, `${label} address`), toggle)),
    h("code", { className: "address" }, address),
    qr);
}

/** A position's details, shown under its row: what it cost, what it made (sold and still held), since when. Unknowns left out. */
function pnlFacts(p: PnlPosition) {
  const signed = (value: string | null) => { const n = num(value); return n === null ? null : h("span", { className: pnlClass(n) }, signedUsd(n)); };
  const avg = num(p.avgCostUsd), cost = num(p.costBasisUsd);
  const facts: [string, Child | null][] = [
    ["Average cost", avg === null ? null : priceUsd(avg)],
    ["Cost basis", cost === null ? null : usd(String(cost))],
    ["Realized PnL", signed(p.realizedPnlUsd)],
    ["Unrealized PnL", signed(p.unrealizedPnlUsd)],
    ["First buy", p.firstBuyAt ? new Date(p.firstBuyAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null],
    ["Held for", p.avgHoldSeconds === null ? null : heldFor(p.avgHoldSeconds)],
  ];
  return h("dl", { className: "rows pnl-facts" }, ...facts.filter(([, value]) => value !== null).flatMap(([label, value]) => [h("dt", {}, label), h("dd", {}, value)]),
    ...(p.costedShare < 1 ? [h("p", { className: "fine left pnl-note" }, "Part of this balance arrived before MAXXING's trade history: it counts in the value, not in the PnL.")] : []));
}

/**
 * One holding. With its PnL (total and percentage under the value), the row opens to the position's details; `open` keeps the
 * rows a person opened open when the balances are read again.
 */
function holdingRow(item: Holding, networkName: (chainId: string) => string, pnl: PnlPosition | null, open: Set<string>): HTMLLIElement {
  // The token's initial, not its picture: the window loads images only from itself and the API, so no image host learns who is
  // looking at which wallet.
  const mark = h("span", { className: "token-mark letter", "aria-hidden": "true" }, (item.symbol ?? "?").slice(0, 1));
  const gain = pnl ? num(pnl.totalPnlUsd) : null;
  const figures = h("div", { className: "holding-figures" }, h("strong", {}, usd(item.valueUsd) ?? "—"), h("small", { className: "note" }, `${item.amount} ${item.symbol ?? ""}`.trim()),
    gain === null ? null : h("small", { className: pnlClass(gain) }, `${signedUsd(gain)}${pnl!.pnlPct !== null ? ` · ${signedPct(pnl!.pnlPct)}` : ""}`));
  const row = h("li", { className: "holding" }, mark,
    h("div", { className: "holding-text" }, h("strong", {}, item.symbol ?? item.name ?? "Token"), h("small", { className: "note" }, networkName(item.chainId))),
    figures);
  if (!pnl || !item.token) return row;
  const key = pnlKey(item.chainId, item.token);
  const facts = pnlFacts(pnl);
  const set = (shown: boolean) => { facts.hidden = !shown; row.setAttribute("aria-expanded", String(shown)); if (shown) open.add(key); else open.delete(key); };
  row.setAttribute("role", "button"); row.tabIndex = 0;
  row.setAttribute("aria-label", `${item.symbol ?? item.name ?? "Token"}: profit and loss details`);
  row.addEventListener("click", () => set(facts.hidden));
  row.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); set(facts.hidden); } });
  row.append(facts);
  set(open.has(key));
  return row;
}

export type OnrampAsset = { networkId: string; coin: "USDC" | "NATIVE"; providers: string[] };
export type OnrampOffer = { available: boolean; defaultAsset: { networkId: string; coin: string } | null; assets: OnrampAsset[]; providers: { id: string; name: string }[]; fiat: string };
const NO_OFFER: OnrampOffer = { available: false, defaultAsset: null, assets: [], providers: [], fiat: "USD" };

/** Whether buying with a card is offered for this app now: the coins and networks, and the providers in admin's order. */
export async function readOnramp(appId: string | null, fetcher: typeof fetch = fetch): Promise<OnrampOffer> {
  try {
    const response = await fetcher(`${API_URL}/v1/wallet-apps/onramp${appId ? `?app=${encodeURIComponent(appId)}` : ""}`, { credentials: "omit", referrerPolicy: "no-referrer" });
    const body = await response.json() as OnrampOffer;
    return response.ok && body?.available && Array.isArray(body.assets) ? body : NO_OFFER;
  } catch { return NO_OFFER; }
}

/** The providers' checkout sites: a link anywhere else is never opened. */
const CHECKOUT_HOSTS = ["https://global.transak.com", "https://global-stg.transak.com", "https://buy.moonpay.com", "https://buy-sandbox.moonpay.com", "https://pay.coinbase.com"];
export const isCheckoutUrl = (url: string) => CHECKOUT_HOSTS.some(host => url === host || url.startsWith(`${host}/`) || url.startsWith(`${host}?`));

/** A one-time checkout link at the provider for this address. */
export async function onrampLink(input: { appId: string | null; address: string; networkId: string; coin: string; amount: number | null; provider: string | null }, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(`${API_URL}/v1/wallet-apps/onramp/session`, {
    method: "POST", credentials: "omit", referrerPolicy: "no-referrer", headers: { "content-type": "application/json" },
    body: JSON.stringify({ app: input.appId, address: input.address, networkId: input.networkId, coin: input.coin, amount: input.amount, provider: input.provider }),
  });
  const body = await response.json().catch(() => ({})) as { url?: string; error?: string };
  if (!response.ok || typeof body.url !== "string" || !isCheckoutUrl(body.url)) throw new Error(body.error ?? "ONRAMP_UNAVAILABLE");
  return body.url;
}

/** "Buy": a coin with a card at the provider's own checkout, sent to this wallet. Only the address, coin and amount go to the provider. */
function buyPane(wallet: { evm: string; solana: string }, offer: OnrampOffer, networkName: (chainId: string) => string, appId: string | null) {
  const key = (a: { networkId: string; coin: string }) => `${a.networkId}|${a.coin}`;
  let asset = offer.assets.find(a => offer.defaultAsset && key(a) === key(offer.defaultAsset)) ?? offer.assets[0]!;
  let provider: string | null = null;
  let amount: number | null = 50;
  const nameOf = (id: string) => offer.providers.find(p => p.id === id)?.name ?? id;
  const money = (value: number) => { try { return value.toLocaleString("en-US", { style: "currency", currency: offer.fiat, maximumFractionDigits: 0 }); } catch { return `${value} ${offer.fiat}`; } };
  const coinName = (a: OnrampAsset) => a.coin === "USDC" ? "USDC" : (getChain(a.networkId)?.nativeSymbol ?? "coin");
  const providerSelect = h("select", { "aria-label": "Pay with" }) as HTMLSelectElement;
  const fillProviders = () => {
    providerSelect.replaceChildren(...asset.providers.map(id => h("option", { value: id }, nameOf(id))));
    provider = asset.providers[0] ?? null;
    providerSelect.hidden = asset.providers.length < 2;
    go.textContent = `Continue to ${provider ? nameOf(provider) : "checkout"}`;
  };
  providerSelect.addEventListener("change", () => { provider = providerSelect.value; go.textContent = `Continue to ${nameOf(provider)}`; });
  const select = h("select", { "aria-label": "Coin and network", onChange: (event: Event) => {
    asset = offer.assets.find(a => key(a) === (event.target as HTMLSelectElement).value) ?? asset;
    fillProviders();
  } }, ...offer.assets.map(a => h("option", { value: key(a), selected: key(a) === key(asset) }, `${coinName(a)} on ${networkName(a.networkId)}`)));
  const amounts = [25, 50, 100, 250].map(value => {
    const button = h("button", { type: "button", className: value === amount ? "secondary small on" : "secondary small", "aria-pressed": String(value === amount), onClick: () => {
      amount = value;
      for (const b of amounts) { const on = b.textContent === money(value); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    } }, money(value));
    return button;
  });
  const status = h("p", { className: "error", role: "alert" });
  const go = h("button", { type: "button", onClick: async () => {
    status.textContent = "";
    // Opened now, from the click, so the browser doesn't block it; pointed at the checkout once the link arrives.
    const opened = window.open("about:blank", "_blank");
    try {
      const url = await onrampLink({ appId, address: asset.networkId.startsWith("solana:") ? wallet.solana : wallet.evm, networkId: asset.networkId, coin: asset.coin, amount, provider });
      if (opened) { opened.opener = null; opened.location.href = url; } else window.open(url, "_blank", "noopener");
    } catch {
      opened?.close();
      status.textContent = "Checkout isn't available right now. Try again later, or pick another provider.";
    }
  } }, "Continue");
  fillProviders();
  return h("div", { role: "tabpanel", hidden: true },
    h("p", {}, `Buy with a card or bank (${offer.fiat}). The provider checks your identity and takes the payment on its own site; MAXXING never sees your card or ID.`),
    h("label", {}, h("small", { className: "note" }, "Buy"), select),
    h("div", { className: "amounts", role: "group", "aria-label": "Amount" }, ...amounts),
    h("label", {}, h("small", { className: "note" }, "Pay with"), providerSelect),
    status, go,
    h("p", { className: "note" }, "It arrives at this wallet's address. The provider may ask you to sign in or create an account."));
}

/** The screen. `close` answers the app and ends the request. `start` opens on a tab ("buy" from the SDK's openWallet({ view: "buy" })). */
export function walletHomeView(input: { header: Node; wallet: { label: string; evm: string; solana: string }; networkName: (chainId: string) => string; close: () => void; load?: () => Promise<Portfolio>; onramp?: () => Promise<OnrampOffer>; start?: "holdings" | "receive" | "buy"; appId?: string | null;
  /** Profit and loss beside the balances (readPnl); null shows none. */
  pnl?: () => Promise<WalletPnl | null>;
  /** Live balances: follows the wallet and calls back when it may have changed (window/live.ts followWallet). Off when left out. */
  live?: (wallet: { evm: string; solana: string }, chainIds: string[], appId: string | null, onChange: () => void) => () => void }) {
  const total = h("p", { className: "total" }, "…");
  const totalPnl = h("p", { className: "pnl", hidden: true, "data-testid": "total-pnl" });
  const list = h("ul", { className: "holdings", "aria-live": "polite" }, h("li", { className: "note" }, "Loading what you hold…"));
  const tabs: Record<"holdings" | "receive" | "buy", HTMLElement> = {
    holdings: h("button", { type: "button", role: "tab", "aria-selected": "true" }, "Holdings"),
    receive: h("button", { type: "button", role: "tab", "aria-selected": "false" }, "Receive"),
    buy: h("button", { type: "button", role: "tab", "aria-selected": "false", hidden: true }, "Buy"),
  };
  const panes = {
    holdings: h("div", { role: "tabpanel" }, list),
    receive: h("div", { role: "tabpanel", hidden: true },
      receiveRow("EVM networks", "Ethereum, Base and every EVM network: the same address", input.wallet.evm),
      receiveRow("Solana", "Solana and SPL tokens", input.wallet.solana),
      h("p", { className: "warn" }, "Send only on these networks. Coins sent on a network this wallet doesn't support can't be recovered.")),
    buy: h("div", { role: "tabpanel", hidden: true }) as HTMLElement,
  };
  let selected: keyof typeof tabs = "holdings";
  const pick = (name: keyof typeof tabs) => {
    selected = name;
    for (const key of Object.keys(tabs) as (keyof typeof tabs)[]) { tabs[key].setAttribute("aria-selected", String(key === name)); panes[key].hidden = key !== name; }
  };
  tabs.holdings.addEventListener("click", () => pick("holdings"));
  tabs.receive.addEventListener("click", () => pick("receive"));
  tabs.buy.addEventListener("click", () => pick("buy"));
  if (input.start === "receive") pick("receive");
  // Buy shows only when the on-ramp is switched on; opened on Buy, it waits for that answer, else shows Receive.
  void (input.onramp ?? (() => readOnramp(input.appId ?? null)))().then(offer => {
    if (!offer.available || !offer.assets.length) { if (input.start === "buy" && selected === "holdings") pick("receive"); return; }
    const pane = buyPane(input.wallet, offer, input.networkName, input.appId ?? null);
    panes.buy.replaceWith(pane);
    panes.buy = pane;
    tabs.buy.hidden = false;
    pick(input.start === "buy" ? "buy" : selected);
  });
  const load = input.load ?? (() => readPortfolio(input.wallet));
  const loadPnl = input.pnl ?? (() => readPnl(input.wallet));
  let shownOnce = false, reading = 0, pnlReading = 0;
  let shown: Portfolio | null = null, pnl: WalletPnl | null = null;
  const opened = new Set<string>();
  const positionOf = (item: Holding) => item.token && pnl ? pnl.positions.get(pnlKey(item.chainId, item.token)) ?? null : null;
  const showPnl = () => {
    const gain = pnl?.totalPnlUsd ?? null;
    totalPnl.hidden = gain === null || !shown;
    if (gain === null) return;
    totalPnl.className = pnlClass(gain);
    totalPnl.textContent = `${signedUsd(gain)}${pnl!.pnlPct !== null ? ` (${signedPct(pnl!.pnlPct)})` : ""} PnL`;
  };
  const show = (portfolio: Portfolio) => {
    shown = portfolio;
    total.textContent = portfolio.totalUsd === null ? "Balance unavailable" : usd(portfolio.totalUsd) ?? "—";
    showPnl();
    list.replaceChildren(...(portfolio.holdings.length
      ? portfolio.holdings.slice(0, 50).map(item => holdingRow(item, input.networkName, positionOf(item), opened))
      : [h("li", { className: "note" }, portfolio.complete ? "Nothing here yet. Use Receive to add funds." : "Your balances couldn't be read right now.")]),
      ...(portfolio.complete || !portfolio.holdings.length ? [] : [h("li", { className: "note" }, "Some balances couldn't be read; the list may be incomplete.")]));
    shownOnce = true;
  };
  /** Reads the balances; a later read's answer wins, and a failed re-read keeps what is shown. */
  const read = () => {
    const mine = ++reading;
    // PnL is read beside the balances and drawn into them when it comes; a failed re-read keeps what is shown.
    const pnlMine = ++pnlReading;
    void loadPnl().catch(() => null).then(answer => {
      if (pnlMine !== pnlReading || closed || (answer === null && pnl !== null)) return;
      pnl = answer;
      if (shown) show(shown);
    });
    return load().then(portfolio => { if (mine === reading) show(portfolio); return portfolio; }, () => {
      if (mine !== reading || shownOnce) return null;
      total.textContent = "Balance unavailable"; list.replaceChildren(h("li", { className: "note" }, "Your balances couldn't be read right now. Try again later."));
      return null;
    });
  };
  // Live balances (window/live.ts): a push, a block with a change on a network held, or the window coming back reads again.
  let stopLive: (() => void) | null = null, closed = false;
  void read().then(portfolio => {
    if (!input.live || closed) return;
    stopLive = input.live(input.wallet, chainsToWatch(portfolio?.holdings ?? []), input.appId ?? null, () => { void read(); });
  });
  const done = () => { closed = true; stopLive?.(); stopLive = null; input.close(); };
  return h("main", { className: "wallet-home" }, input.header,
    h("div", { className: "home-top" }, h("div", {}, h("small", { className: "note" }, input.wallet.label), total, totalPnl)),
    h("div", { className: "tabs", role: "tablist" }, tabs.holdings, tabs.receive, tabs.buy),
    panes.holdings, panes.receive, panes.buy,
    h("button", { type: "button", onClick: done }, "Done"));
}

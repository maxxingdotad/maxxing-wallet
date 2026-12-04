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

export type Holding = { chainId: string; symbol: string | null; name: string | null; imageUrl: string | null; amount: string; valueUsd: string | null; native: boolean };
export type Portfolio = { totalUsd: string | null; holdings: Holding[]; complete: boolean };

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
    // The API's portfolio rows (lib/codex-portfolio.ts): chainId, token, symbol, name, imageUrl, balanceRaw, decimals, balanceUsd.
    for (const item of answer.value.holdings?.items ?? []) {
      const raw = String(item.balanceRaw ?? ""), token = String(item.token ?? "");
      if (!/^\d+$/.test(raw) || typeof item.decimals !== "number") continue;
      holdings.push({
        chainId: String(item.chainId ?? ""), symbol: typeof item.symbol === "string" ? item.symbol.slice(0, 16) : null,
        name: typeof item.name === "string" ? item.name.slice(0, 40) : null,
        imageUrl: typeof item.imageUrl === "string" && /^https:\/\//.test(item.imageUrl) ? item.imageUrl : null,
        amount: shortAmount(raw, item.decimals), valueUsd: item.balanceUsd == null ? null : String(item.balanceUsd),
        native: /^(0x0{40}|native)$/i.test(token) || token === "So11111111111111111111111111111111111111112",
      });
    }
  }
  holdings.sort((a, b) => Number(b.valueUsd ?? 0) - Number(a.valueUsd ?? 0));
  const total = holdings.reduce((sum, item) => sum + (item.valueUsd ? Number(item.valueUsd) : 0), 0);
  return { totalUsd: holdings.length ? total.toFixed(2) : complete ? "0.00" : null, holdings, complete };
}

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

function holdingRow(item: Holding, networkName: (chainId: string) => string): HTMLLIElement {
  // The token's initial, not its picture: the window loads images only from itself and the API, so no image host learns who is
  // looking at which wallet.
  const mark = h("span", { className: "token-mark letter", "aria-hidden": "true" }, (item.symbol ?? "?").slice(0, 1));
  return h("li", { className: "holding" }, mark,
    h("div", { className: "holding-text" }, h("strong", {}, item.symbol ?? item.name ?? "Token"), h("small", { className: "note" }, networkName(item.chainId))),
    h("div", { className: "holding-figures" }, h("strong", {}, usd(item.valueUsd) ?? "—"), h("small", { className: "note" }, `${item.amount} ${item.symbol ?? ""}`.trim())));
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
  /** Live balances: follows the wallet and calls back when it may have changed (window/live.ts followWallet). Off when left out. */
  live?: (wallet: { evm: string; solana: string }, chainIds: string[], appId: string | null, onChange: () => void) => () => void }) {
  const total = h("p", { className: "total" }, "…");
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
  let shownOnce = false, reading = 0;
  const show = (portfolio: Portfolio) => {
    total.textContent = portfolio.totalUsd === null ? "Balance unavailable" : usd(portfolio.totalUsd) ?? "—";
    list.replaceChildren(...(portfolio.holdings.length
      ? portfolio.holdings.slice(0, 50).map(item => holdingRow(item, input.networkName))
      : [h("li", { className: "note" }, portfolio.complete ? "Nothing here yet. Use Receive to add funds." : "Your balances couldn't be read right now.")]),
      ...(portfolio.complete || !portfolio.holdings.length ? [] : [h("li", { className: "note" }, "Some balances couldn't be read; the list may be incomplete.")]));
    shownOnce = true;
  };
  /** Reads the balances; a later read's answer wins, and a failed re-read keeps what is shown. */
  const read = () => {
    const mine = ++reading;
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
    h("div", { className: "home-top" }, h("div", {}, h("small", { className: "note" }, input.wallet.label), total)),
    h("div", { className: "tabs", role: "tablist" }, tabs.holdings, tabs.receive, tabs.buy),
    panes.holdings, panes.receive, panes.buy,
    h("button", { type: "button", onClick: done }, "Done"));
}

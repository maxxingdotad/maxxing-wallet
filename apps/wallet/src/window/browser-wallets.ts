/**
 * Browser wallets (MetaMask, Rabby, Coinbase Wallet…) as the wallet window sees them: EIP-6963 announcements on this page.
 * The window only ever asks one for its address and for one signature over a sign-in message it shows first; it never sends a
 * transaction through it and never hands it anything of the MAXXING wallet.
 */
export type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };
export type BrowserWallet = { uuid: string; name: string; icon: string; rdns: string; provider: Eip1193 };

// Icons render only in an <img>, which runs no script. The window's policy loads images from itself, data: and the API only, so
// an https icon (some wallets send one) would not load: the wallet's initial shows instead.
const SAFE_ICON = /^data:image\/[a-z0-9.+-]+[;,]/i;
const found = new Map<string, BrowserWallet>();
let listening = false;

function heard(event: Event) {
  const detail = (event as CustomEvent<{ info?: Record<string, unknown>; provider?: Eip1193 }>).detail;
  const info = detail?.info, provider = detail?.provider;
  if (!info || typeof provider?.request !== "function") return;
  const uuid = String(info.uuid ?? "").trim(), name = String(info.name ?? "").trim().slice(0, 60), rdns = String(info.rdns ?? "").trim().slice(0, 120);
  // MAXXING's own extension signs in with the MAXXING wallet itself, not as an outside wallet.
  if (!uuid || !name || !rdns || rdns === "ad.maxxing.wallet") return;
  const icon = String(info.icon ?? "").trim();
  found.set(uuid, { uuid, name, rdns, provider, icon: icon.length <= 1_048_576 && SAFE_ICON.test(icon) ? icon : "" });
}

/** Asks installed wallets to announce themselves and waits briefly for them; returns those heard, by name. */
export async function discoverBrowserWallets(waitMs = 250): Promise<BrowserWallet[]> {
  if (typeof window === "undefined") return [];
  if (!listening) { listening = true; window.addEventListener("eip6963:announceProvider", heard as EventListener); }
  window.dispatchEvent(new Event("eip6963:requestProvider"));
  await new Promise(resolve => setTimeout(resolve, waitMs));
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The wallet's current address, asking the person to connect it if needed. */
export async function browserWalletAddress(wallet: BrowserWallet): Promise<string> {
  const accounts = await wallet.provider.request({ method: "eth_requestAccounts" }) as unknown;
  const address = Array.isArray(accounts) ? String(accounts[0] ?? "") : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("BROWSER_WALLET_NO_ACCOUNT");
  return address;
}

/** One personal_sign over `message` (text, hex-encoded as EIP-191 expects). */
export async function browserWalletSign(wallet: BrowserWallet, address: string, message: string): Promise<string> {
  const hex = `0x${Array.from(new TextEncoder().encode(message), b => b.toString(16).padStart(2, "0")).join("")}`;
  const signature = await wallet.provider.request({ method: "personal_sign", params: [hex, address] });
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130,}$/.test(signature)) throw new Error("BROWSER_WALLET_NO_SIGNATURE");
  return signature;
}

/** Test hook. */
export function forgetBrowserWallets() { found.clear(); }

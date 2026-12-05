/** Sign-in messages (EIP-4361), checked before the wallet shows one as a sign-in. */
import { keccak256, stringToHex } from "viem";
import { formatSignInMessage, parseSignInMessage, signInDomainMatches, type SignInMessage } from "@maxxing/wallet-sdk/siwe";
// Nonce freshness is checked by the API, which consumes each nonce once; the wallet checks the challenge's age.

export type { SignInMessage };
export type SignInCheck =
  | { ok: true; message: SignInMessage; warnings: string[] }
  | { ok: false; code: "SIGN_IN_WRONG_SITE" | "SIGN_IN_WRONG_ACCOUNT" | "SIGN_IN_EXPIRED" | "SIGN_IN_NOT_YET_VALID"; message: SignInMessage };

/** Reads a sign-in message and checks it against the site asking and the wallet signing. Null when the text isn't one. */
export function checkSignIn(text: string, origin: string, address: string, now = Date.now()): SignInCheck | null {
  const message = parseSignInMessage(text);
  if (!message) return null;
  if (!signInDomainMatches(message, origin)) return { ok: false, code: "SIGN_IN_WRONG_SITE", message };
  if (message.address.toLowerCase() !== address.toLowerCase()) return { ok: false, code: "SIGN_IN_WRONG_ACCOUNT", message };
  if (message.expirationTime && now > Date.parse(message.expirationTime)) return { ok: false, code: "SIGN_IN_EXPIRED", message };
  if (message.notBefore && now < Date.parse(message.notBefore)) return { ok: false, code: "SIGN_IN_NOT_YET_VALID", message };
  const warnings: string[] = [];
  try { if (new URL(message.uri).host.toLowerCase() !== message.domain.toLowerCase()) warnings.push(`It also names ${new URL(message.uri).host}.`); } catch { warnings.push("Its address line isn't a normal web address."); }
  return { ok: true, message, warnings };
}

/** The two statements MAXXING's own sign-in uses (the MAXXING API writes them). Anything else is not a first-party sign-in. */
const FIRST_PARTY_PLAIN = "Sign in to MAXXING. This does not submit a transaction.";
const firstPartyLinked = (solana: string) => `Sign in to MAXXING and link Solana wallet ${solana} to this account. This does not submit a transaction or authorize spending.`;
/** A challenge the API issued moments ago: it lives ten minutes, and the wallet takes it only within that window. */
const FIRST_PARTY_MAX_AGE_MS = 10 * 60_000;
const FIRST_PARTY_SKEW_MS = 60_000;

export type FirstPartySignIn = { ok: true; message: SignInMessage; linksSolana: boolean } | { ok: false; reason: string };

/**
 * Whether `text` is exactly MAXXING's own sign-in for this wallet, the only message the wallet signs without a screen (once per
 * unlock, see apps/wallet-frame/src/consent.ts). Every part is checked: the sign-in domain (AUTH_DOMAIN), its web address, the
 * account, one of the two fixed statements (the linked Solana wallet must be this wallet's own), the sign-in request id, no
 * resources, and a challenge issued within the last ten minutes that has not expired. It grants nothing but a session; it can
 * never move funds.
 */
export function checkFirstPartySignIn(text: string, input: { authDomain: string; wallet: { evm: string; solana: string }; now?: number }): FirstPartySignIn {
  const now = input.now ?? Date.now();
  const message = parseSignInMessage(text);
  if (!message) return { ok: false, reason: "NOT_A_SIGN_IN" };
  // Byte for byte the standard layout: no extra lines, repeated fields or trailing text the reader would skip over.
  if (formatSignInMessage(message) !== text) return { ok: false, reason: "NOT_EXACT" };
  if (message.family !== "evm") return { ok: false, reason: "WRONG_FAMILY" };
  if (message.domain.toLowerCase() !== input.authDomain.toLowerCase()) return { ok: false, reason: "WRONG_DOMAIN" };
  const local = /^(localhost|127\.0\.0\.1|10\.0\.2\.2|192\.168\.\d{1,3}\.\d{1,3}|[^:]+\.local)(:\d+)?$/.test(message.domain);
  if (message.uri !== `${local ? "http" : "https"}://${message.domain}`) return { ok: false, reason: "WRONG_URI" };
  if (message.address.toLowerCase() !== input.wallet.evm.toLowerCase()) return { ok: false, reason: "WRONG_ACCOUNT" };
  if (message.requestId !== "sign-in" || message.resources.length || message.notBefore !== null || message.chainId !== 1) return { ok: false, reason: "NOT_FIRST_PARTY" };
  const linksSolana = message.statement === firstPartyLinked(input.wallet.solana);
  if (message.statement !== FIRST_PARTY_PLAIN && !linksSolana) return { ok: false, reason: "WRONG_STATEMENT" };
  const issued = Date.parse(message.issuedAt), expires = message.expirationTime ? Date.parse(message.expirationTime) : NaN;
  if (!Number.isFinite(issued) || !Number.isFinite(expires) || issued > now + FIRST_PARTY_SKEW_MS || now - issued > FIRST_PARTY_MAX_AGE_MS
    || expires <= now || expires - issued > FIRST_PARTY_MAX_AGE_MS) return { ok: false, reason: "NOT_FRESH" };
  return { ok: true, message, linksSolana };
}

/** MAXXING's referral passport domain: no chain, no contract, a fixed salt. */
const PASSPORT_SALT = keccak256(stringToHex("protocol/referral/passport/v1"));

/**
 * Whether typed data is exactly MAXXING's referral passport for this wallet: "this wallet was invited by that one". It names no
 * chain or contract, moves no funds and grants no spending, so the home site's request needs no second screen after the person
 * pressed Accept on MAXXING's own invite card.
 */
export function isReferralPassport(typed: unknown, evm: string): boolean {
  const t = typed as { domain?: Record<string, unknown>; types?: Record<string, unknown>; primaryType?: unknown; message?: Record<string, unknown> } | null;
  if (!t?.domain || !t.types || !t.message || t.primaryType !== "ReferralPassport") return false;
  const domainKeys = Object.keys(t.domain).sort().join(",");
  if (domainKeys !== "name,salt,version" || t.domain.name !== "Global Referral Passport" || t.domain.version !== "1" || String(t.domain.salt).toLowerCase() !== PASSPORT_SALT) return false;
  const typeNames = Object.keys(t.types).filter(name => name !== "EIP712Domain");
  const fields = JSON.stringify(t.types.ReferralPassport);
  if (typeNames.join(",") !== "ReferralPassport" || fields !== JSON.stringify([{ name: "trader", type: "address" }, { name: "referrer", type: "address" }])) return false;
  const { trader, referrer } = t.message;
  if (Object.keys(t.message).sort().join(",") !== "referrer,trader" || typeof trader !== "string" || typeof referrer !== "string") return false;
  return /^0x[0-9a-fA-F]{40}$/.test(referrer) && trader.toLowerCase() === evm.toLowerCase() && referrer.toLowerCase() !== evm.toLowerCase();
}

/** "in 9 minutes", "in 2 hours" */
export function untilText(iso: string, now = Date.now()) {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (minutes < 1) return "in under a minute";
  if (minutes < 90) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} hours` : `in ${Math.round(hours / 24)} days`;
}

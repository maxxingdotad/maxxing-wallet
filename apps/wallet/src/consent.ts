/**
 * The checks every request passes before the frame signs it. Which requests get the approval screen is decided by the `ask` each
 * caller passes: main.ts approves straight away for MAXXING's own site (its embedded wallet) and shows the screen for any other
 * app. The rules below say when the screen may be skipped even for an app that sees it. MAXXING trades (buys, sells, launches:
 * @maxxing/wallet-core/trade-autosign) sign with no screen, the way an embedded wallet signs its own site's actions, unless the user
 * chose "Ask me before every trade" or the day's trades would pass MAXXING's daily cap. Everything else is shown and approved first:
 * sends and withdrawals, any signature the wallet doesn't recognize as a trade, every other app. MAXXING's own sign-in
 * (`signInWithConsent`), checked field by field, also passes without a screen once per unlock. The screen comes from the wallet core
 * (@maxxing/wallet-core/request-view), the same one every MAXXING wallet uses, and the request that gets signed is the one that was
 * shown: a transaction is signed as checked, field by field.
 */
import * as vault from "@maxxing/wallet-core/vault";
import { useTradeAllowance } from "@maxxing/wallet-core/approvals";
import { isMaxxingRouter, recognizeTrade } from "@maxxing/wallet-core/trade-autosign";
import { checkFirstPartySignIn, isReferralPassport } from "@maxxing/wallet-core/sign-in";
import { approvalView, USER_REJECTED, USER_REJECTED_CODE, type ApprovalView, type SigningMethod } from "@maxxing/wallet-core/request-view";
import { cashOrderFeesFit, cashOrderReview, checkCashOrderBatch, type CashOrderTicket } from "@maxxing/wallet-core/cash-order";
import { tradePolicy } from "./trade-policy";

export { approvalView, isSigningMethod, SIGNING_METHODS, USER_REJECTED, type ApprovalView, type SigningMethod } from "@maxxing/wallet-core/request-view";

/** The built-in app: the only one whose trades may sign with no screen. */
const HOME_APP = "maxxing";

/**
 * Whether a request from the home site is a MAXXING trade that signs with no screen now: recognized against MAXXING's policy, not
 * an unlimited allowance, and within the day's cap (which this counts it against). The user's "Ask me before every trade" makes it
 * false.
 */
async function tradeSignsQuietly(method: string, params: unknown, appId: string | undefined, walletId: string, wallet: { evm: string; solana: string }) {
  if (appId !== HOME_APP) return false;
  const policy = await tradePolicy();
  const trade = recognizeTrade(method, params, wallet, policy);
  return Boolean(trade && policy && !trade.spend.unbounded && useTradeAllowance(walletId, trade.spend.cents, policy.dailyCapUsd));
}

/**
 * Signs only after the user approves the request on the wallet's own screen (`ask`), unless it is a MAXXING trade from the home site
 * (tradeSignsQuietly). What is signed is what was shown. A locked wallet refuses before anything is shown; a wallet switched or
 * closed while the screen was open refuses after it.
 */
export async function signWithConsent(method: SigningMethod, params: unknown, origin: string, ask: (view: ApprovalView) => Promise<boolean>, sign: (params: unknown) => unknown, appId?: string): Promise<unknown> {
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  // MAXXING's referral passport for this wallet (checked field by field) follows the Accept press on MAXXING's invite card: it
  // moves nothing and names no chain, so it needs no second screen. Only from the built-in app, and once per unlock: a referrer
  // is permanent, so a second passport in the same unlock shows the screen.
  if (method === "evm.signTypedData" && appId === HOME_APP && isReferralPassport(params, wallet.evm) && !quietUsed(PASSPORT_KEY).includes(wallet.evm.toLowerCase())) {
    markQuiet(PASSPORT_KEY, wallet.evm);
    return sign(params);
  }
  const { view, params: shown } = approvalView(method, params, origin, wallet);
  // A MAXXING trade signs as it was read, with no screen. Handing the account to a contract on its own (evm.signAuthorization) is
  // never a trade.
  if (await tradeSignsQuietly(method, shown, appId, walletId, wallet)) {
    if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
    return sign(shown);
  }
  if (!(await ask(view))) throw Object.assign(new Error(USER_REJECTED), { code: USER_REJECTED_CODE });
  if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  return sign(shown);
}

// ---- A gas-free trade in one screen ----------------------------------------------------------------------------------------------

export type GaslessSignatures = { signature: `0x${string}`; authorization: unknown | null };

// ---- A MAXXING order paid from Cash (a launch or a buy), approved once ----------------------------------------------------------

type HeldOrder = { ticket: CashOrderTicket; walletId: string; origin: string };
/** Order screens approved in this frame whose payment step hasn't come yet. Each is used once; a lock or switch voids it. */
const heldOrders = new Map<string, HeldOrder>();
const newTicketId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
};

/**
 * A launch or buy from Cash in one screen (@maxxing/wallet-core/cash-order): what it does and the most it may take, the order signed
 * on Approve, and a ticket the payment step is held to. Only MAXXING's own app asks for it. A MAXXING trade like the others: with no
 * screen when the order is for MAXXING's router on its chain and its most-it-may-take fits the day's cap (tradeSignsQuietly), unless
 * the user chose "Ask me before every trade". The site shows its own confirmation of a launch before it asks.
 */
export async function signCashOrderWithConsent(params: unknown, origin: string, appId: string, ask: (view: ApprovalView) => Promise<boolean>,
  sign: (typed: unknown) => Promise<`0x${string}`>): Promise<{ signature: `0x${string}`; ticket: string }> {
  if (appId !== HOME_APP) throw new Error("WALLET_METHOD_UNSUPPORTED");
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  const input = params as { order?: unknown; summary?: unknown } | null;
  const { view, order, ticket } = cashOrderReview(input?.order, input?.summary, origin, wallet);
  const policy = await tradePolicy();
  const domain = (order as { domain?: { chainId?: unknown; verifyingContract?: unknown } } | null)?.domain;
  // With no screen, the fees the site states must go where MAXXING's own policy says (cashOrderFeesFit); else the screen shows them.
  const quiet = Boolean(policy?.enabled && isMaxxingRouter(policy, Number(domain?.chainId), domain?.verifyingContract)
    && cashOrderFeesFit(ticket, policy.feeWallets) && useTradeAllowance(walletId, ticket.spendCents, policy.dailyCapUsd));
  if (!quiet) {
    if (!(await ask(view))) throw Object.assign(new Error(USER_REJECTED), { code: USER_REJECTED_CODE });
    if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  }
  const signature = await sign(order);
  const id = newTicketId();
  for (const [key, held] of heldOrders) if (held.ticket.expiresAt * 1000 <= Date.now()) heldOrders.delete(key);
  heldOrders.set(id, { ticket: { ...ticket, orderSignature: signature }, walletId, origin });
  return { signature, ticket: id };
}

/** Called when the wallet locks or signs out: no approved order outlives it. */
export function dropHeldOrders() { heldOrders.clear(); }

/** The payment step of an approved order: signed with no second screen when it matches the ticket, refused when it doesn't. */
async function signHeldOrderPayment(ticketId: string, input: { batch?: unknown; authorization?: unknown }, origin: string,
  sign: { typed: (typed: unknown) => Promise<`0x${string}`>; authorization: (auth: unknown) => Promise<unknown> }): Promise<GaslessSignatures> {
  const held = heldOrders.get(ticketId);
  heldOrders.delete(ticketId);
  if (!held) throw new Error("CASH_ORDER_TICKET_UNKNOWN");
  if (held.origin !== origin || held.walletId !== vault.activePlatformWalletId() || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  checkCashOrderBatch(held.ticket, input.batch, input.authorization ?? null);
  // The same normalising the screen path applies, so the signed batch is exactly what was checked.
  const wallet = vault.platformWalletPublic()!;
  const batch = approvalView("evm.signTypedData", input.batch, origin, wallet);
  const delegation = input.authorization ? approvalView("evm.signAuthorization", input.authorization, origin, wallet) : null;
  const signature = await sign.typed(batch.params);
  const authorization = delegation ? await sign.authorization(delegation.params) : null;
  return { signature, authorization };
}

/**
 * A gas-free trade: the signed batch of calls (typed data) and, the first time on a chain, the account's delegation to the gas-free
 * contract (EIP-7702). A MAXXING trade from the home site signs both with no screen (tradeSignsQuietly: the upgrade only to the
 * reviewed contract on the batch's chain); anything else shows one screen with both, so it is one approval, not two.
 */
export async function signGaslessWithConsent(params: unknown, origin: string, ask: (view: ApprovalView) => Promise<boolean>,
  sign: { typed: (typed: unknown) => Promise<`0x${string}`>; authorization: (auth: unknown) => Promise<unknown> }, appId?: string): Promise<GaslessSignatures> {
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  const input = params as { batch?: unknown; authorization?: unknown; orderTicket?: unknown } | null;
  if (!input?.batch) throw new Error("EIP712_PAYLOAD_INVALID");
  // The payment step of an order approved on its own screen: held to that screen, never shown again, never signed otherwise.
  if (input.orderTicket !== undefined && input.orderTicket !== null) return signHeldOrderPayment(String(input.orderTicket), input, origin, sign);
  const batch = approvalView("evm.signTypedData", input.batch, origin, wallet);
  const delegation = input.authorization ? approvalView("evm.signAuthorization", input.authorization, origin, wallet) : null;
  const quiet = await tradeSignsQuietly("evm.signGaslessTrade", { batch: batch.params, authorization: delegation?.params ?? null }, appId, walletId, wallet);
  if (quiet && (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked())) throw new Error("WALLET_OPERATION_CANCELLED");
  if (!quiet) {
    const view: ApprovalView = delegation
      ? { ...batch.view, title: "Confirm your trade", actions: [...batch.view.actions, ...delegation.view.actions], rows: [...batch.view.rows, ...delegation.view.rows], warnings: [...batch.view.warnings, ...delegation.view.warnings] }
      : batch.view;
    if (!(await ask(view))) throw Object.assign(new Error(USER_REJECTED), { code: USER_REJECTED_CODE });
    if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  }
  const signature = await sign.typed(batch.params);
  const authorization = delegation ? await sign.authorization(delegation.params) : null;
  return { signature, authorization };
}

// ---- MAXXING's own sign-in ------------------------------------------------------------------------------------------------------

/** Addresses that already used their sign-in without a screen since the wallet was last unlocked. Cleared when it locks. */
const QUIET_KEY = "maxxing.signIn.quiet";
/** Addresses that signed a referral passport without a screen since the last unlock. */
const PASSPORT_KEY = "maxxing.passport.quiet";
const quietUsed = (key = QUIET_KEY): string[] => {
  try { const list = JSON.parse(localStorage.getItem(key) ?? "[]"); return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : []; } catch { return []; }
};
function markQuiet(key: string, address: string) {
  try { localStorage.setItem(key, JSON.stringify([...new Set([...quietUsed(key), address.toLowerCase()])].slice(-20))); } catch { /* storage blocked: the next one asks */ }
}
/** Called when the wallet locks or signs out: the next unlock gets its one quiet sign-in (and passport) again. */
export function resetQuietSignIn() { try { localStorage.removeItem(QUIET_KEY); localStorage.removeItem(PASSPORT_KEY); } catch { /* storage blocked */ } }
/** Nonces this frame already signed, so the same challenge never passes twice. */
const signedNonces = new Set<string>();

export type SignInSignatures = { evm: `0x${string}`; solana: string | null };

/**
 * MAXXING's sign-in in one request: the EVM signature and, when the message links the wallet's Solana address, the Solana one,
 * behind one screen at most. Without a screen only when all of these hold: the request comes from the built-in app (`maxxing`), the
 * message is exactly MAXXING's sign-in for this wallet on `authDomain` (checkFirstPartySignIn: account, statement, request id,
 * a challenge from the last ten minutes), this frame has not signed its nonce before, the wallet is unlocked, and this address has
 * not used its quiet sign-in since the last unlock. Anything else shows the usual sign-in screen; a message that is not MAXXING's
 * sign-in at all is refused (it belongs to evm.signMessage).
 */
export async function signInWithConsent(params: unknown, origin: string, appId: string, authDomain: string, ask: (view: ApprovalView) => Promise<boolean>,
  sign: { evm: (message: string) => Promise<`0x${string}`>; solana: (bytes: Uint8Array) => Promise<Uint8Array> }): Promise<SignInSignatures> {
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  const text = (params as { message?: unknown } | null)?.message;
  if (typeof text !== "string") throw new Error("INVALID_SIGN_REQUEST");
  const check = checkFirstPartySignIn(text, { authDomain, wallet });
  if (!check.ok) throw new Error(`SIGN_IN_INVALID:${check.reason}`);
  if (signedNonces.has(check.message.nonce)) throw new Error("SIGN_IN_INVALID:NONCE_REUSED");
  const address = wallet.evm.toLowerCase();
  const quiet = appId === "maxxing" && !quietUsed().includes(address);
  if (!quiet) {
    const { view } = approvalView("evm.signMessage", { message: text }, origin, wallet);
    if (check.linksSolana) view.actions.push("Your Solana wallet signs this too, so both join one account.");
    if (!(await ask(view))) throw Object.assign(new Error(USER_REJECTED), { code: USER_REJECTED_CODE });
    if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  }
  signedNonces.add(check.message.nonce);
  // Marked before signing, so two requests at once cannot both pass without a screen.
  if (quiet) markQuiet(QUIET_KEY, address);
  const evm = await sign.evm(text);
  const solana = check.linksSolana ? Array.from(await sign.solana(new TextEncoder().encode(text)), byte => byte.toString(16).padStart(2, "0")).join("") : null;
  return { evm, solana };
}

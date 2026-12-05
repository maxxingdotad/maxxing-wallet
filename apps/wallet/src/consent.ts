/**
 * What the hidden frame does before it signs a request from the home site (maxxing.ad). Every signature is shown and approved
 * first, unless the user turned on one-tap signing for the wallet (@maxxing/wallet-core/approvals). The one exception is MAXXING's
 * own sign-in (`signInWithConsent`): checked field by field, it passes without a screen once per unlock. The screen comes from the
 * wallet core (@maxxing/wallet-core/request-view), the same one every MAXXING wallet uses, and the request that gets signed is the
 * one that was shown: a transaction is signed as checked, field by field.
 */
import * as vault from "@maxxing/wallet-core/vault";
import { oneTapEnabled, useOneTapAllowance } from "@maxxing/wallet-core/approvals";
import { requestDollarSpend } from "@maxxing/wallet-core/one-tap-spend";
import { checkFirstPartySignIn, isReferralPassport } from "@maxxing/wallet-core/sign-in";
import { approvalView, USER_REJECTED, USER_REJECTED_CODE, type ApprovalView, type SigningMethod } from "@maxxing/wallet-core/request-view";

export { approvalView, isSigningMethod, SIGNING_METHODS, USER_REJECTED, type ApprovalView, type SigningMethod } from "@maxxing/wallet-core/request-view";

/**
 * Signs only after the user approves the request on the wallet's own screen (`ask`), unless they turned on one-tap trading for the
 * active wallet. What is signed is what was shown. A locked wallet refuses before anything is shown; a wallet switched or closed
 * while the screen was open refuses after it.
 */
export async function signWithConsent(method: SigningMethod, params: unknown, origin: string, ask: (view: ApprovalView) => Promise<boolean>, sign: (params: unknown) => unknown, appId?: string): Promise<unknown> {
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  // MAXXING's referral passport for this wallet (checked field by field) follows the Accept press on MAXXING's invite card: it
  // moves nothing and names no chain, so it needs no second screen. Only from the built-in app, and once per unlock: a referrer
  // is permanent, so a second passport in the same unlock shows the screen.
  if (method === "evm.signTypedData" && appId === "maxxing" && isReferralPassport(params, wallet.evm) && !quietUsed(PASSPORT_KEY).includes(wallet.evm.toLowerCase())) {
    markQuiet(PASSPORT_KEY, wallet.evm);
    return sign(params);
  }
  // One-tap never covers handing the account to a contract (EIP-7702): that always asks, even while one-tap is on. Nor does a
  // request over the daily dollar-coin limit, or one allowing an unlimited amount: those ask as usual.
  if (oneTapEnabled(walletId) && method !== "evm.signAuthorization") {
    const spend = requestDollarSpend(method, params, wallet);
    if (!spend.unbounded && useOneTapAllowance(walletId, spend.cents)) return sign(params);
  }
  const { view, params: shown } = approvalView(method, params, origin, wallet);
  if (!(await ask(view))) throw Object.assign(new Error(USER_REJECTED), { code: USER_REJECTED_CODE });
  if (vault.activePlatformWalletId() !== walletId || !vault.platformWalletUnlocked()) throw new Error("WALLET_OPERATION_CANCELLED");
  return sign(shown);
}

// ---- A gas-free trade in one screen ----------------------------------------------------------------------------------------------

export type GaslessSignatures = { signature: `0x${string}`; authorization: unknown | null };

/**
 * A gas-free trade: the signed batch of calls (typed data) and, the first time on a chain, the account's delegation to the gas-free
 * contract (EIP-7702). One screen shows both, so the trade is one approval, not two. One-tap may cover the batch alone, as before;
 * a delegation always shows the screen, and the screen then covers the batch too.
 */
export async function signGaslessWithConsent(params: unknown, origin: string, ask: (view: ApprovalView) => Promise<boolean>,
  sign: { typed: (typed: unknown) => Promise<`0x${string}`>; authorization: (auth: unknown) => Promise<unknown> }): Promise<GaslessSignatures> {
  const walletId = vault.activePlatformWalletId();
  const wallet = vault.platformWalletPublic();
  if (!vault.platformWalletUnlocked() || !wallet || !walletId) throw new Error("WALLET_LOCKED");
  const input = params as { batch?: unknown; authorization?: unknown } | null;
  if (!input?.batch) throw new Error("EIP712_PAYLOAD_INVALID");
  const batch = approvalView("evm.signTypedData", input.batch, origin, wallet);
  const delegation = input.authorization ? approvalView("evm.signAuthorization", input.authorization, origin, wallet) : null;
  let approved = false;
  if (!delegation && oneTapEnabled(walletId)) {
    const spend = requestDollarSpend("evm.signTypedData", input.batch, wallet);
    approved = !spend.unbounded && useOneTapAllowance(walletId, spend.cents);
  }
  if (!approved) {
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

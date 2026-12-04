/**
 * Stable reasons for wallet errors. Every `ProviderRpcError` the SDK throws carries a `reason` from this list next to its
 * EIP-1193 number, so an app can show its own words without matching message text. A reason is never renamed or reused;
 * new ones may be added, so treat an unknown reason by its number.
 */
export const WALLET_ERROR_REASONS = {
  USER_REJECTED: "The user cancelled, or closed the wallet window.",
  UNAUTHORIZED: "Not connected, or this account isn't the connected one. Connect again.",
  UNSUPPORTED: "The wallet doesn't support this request.",
  DISCONNECTED: "The wallet disconnected.",
  NETWORK_UNAVAILABLE: "The network's RPC can't be reached right now. Try again.",
  UNSUPPORTED_CHAIN: "The wallet doesn't support this network.",
  INVALID_PARAMS: "The request's parameters are invalid (address, amount, network or data).",
  INTERNAL: "Something went wrong in the wallet. Try again.",
  WALLET_CHANGED: "The user switched wallets while the request was open. Connect again.",
  PERMISSION_INVALID: "requestPermissions: a limit is missing or invalid (each perTx at most its total, durationSec 60 to 604800, at least one contract or token).",
  PERMISSION_NETWORK_UNKNOWN: "requestPermissions: a network the wallet doesn't know, so its limit can't be shown.",
  PERMISSION_TOKEN_UNKNOWN: "requestPermissions: a token the wallet doesn't know, so its amounts can't be shown.",
  WALLET_APP_UNKNOWN: "This app id isn't registered with MAXXING.",
  WALLET_APP_SUSPENDED: "MAXXING has blocked this app.",
  WALLET_APP_IN_REVIEW: "The app is waiting for review; until then it works only on localhost.",
  WALLET_APP_WRONG_SITE: "This website isn't in the app's Websites list in the dashboard.",
  WALLET_APP_MISMATCH: "The request named a different app than the wallet window was opened for.",
  WALLET_APP_LOOKUP_FAILED: "The wallet couldn't check the app with MAXXING. Try again.",
  WALLET_METHOD_UNSUPPORTED: "The wallet window doesn't offer this method.",
  WALLET_PROTOCOL_UNSUPPORTED: "This SDK version is too old or too new for the wallet. Update @maxxing/wallet-sdk.",
  WALLET_REQUEST_FAILED: "The wallet couldn't finish the request. Try again.",
  INVALID_SIGN_REQUEST: "The signature request couldn't be read (bad message, typed data or transaction).",
} as const;

export type WalletErrorReason = keyof typeof WALLET_ERROR_REASONS;

const BY_NUMBER: Record<number, WalletErrorReason> = {
  4001: "USER_REJECTED", 4100: "UNAUTHORIZED", 4200: "UNSUPPORTED", 4900: "DISCONNECTED", 4901: "NETWORK_UNAVAILABLE",
  4902: "UNSUPPORTED_CHAIN", [-32602]: "INVALID_PARAMS", [-32603]: "INTERNAL",
};

const isReason = (value: string): value is WalletErrorReason => Object.prototype.hasOwnProperty.call(WALLET_ERROR_REASONS, value);

/**
 * The reason for an EIP-1193 number and message. The wallet window sends its own reason as the message (WALLET_APP_WRONG_SITE);
 * anything else falls back to the number's reason.
 */
export function reasonFor(code: number, message: string): WalletErrorReason {
  if (isReason(message)) return message;
  return BY_NUMBER[code] ?? "INTERNAL";
}

/**
 * A stable code for any error the SDK throws: a wallet reason (`USER_REJECTED`), a sign-in check (`WRONG_NONCE`), a webhook
 * check (`BAD_SIGNATURE`) or a Data API code (`RATE_LIMITED`). Null for anything else.
 */
export function errorReason(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const value = error as { reason?: unknown; code?: unknown; name?: unknown };
  if (typeof value.reason === "string") return value.reason;
  if (typeof value.code === "string" && typeof value.name === "string" && /^(SignInError|WebhookVerificationError|MaxxingDataError)$/.test(value.name)) return value.code;
  return null;
}

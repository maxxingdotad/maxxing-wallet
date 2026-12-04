/**
 * The words and screen for partner permissions (wallet-core/permissions.ts): what an app asks to sign without a prompt, shown in
 * full before the user allows it, and the same limits on the connected-apps page with what is left.
 */
import { formatUnits } from "viem";
import { getChain } from "@maxxing/wallet-core/chains";
import { knownEvmToken, networkKnown, networkName, short } from "@maxxing/wallet-core/review";
import type { AppPermission, PermissionRequest } from "@maxxing/wallet-core/permissions";
import { h } from "./signin-view";

const trim = (value: string, decimals = 6) => {
  const [whole, fraction = ""] = value.split(".");
  const cut = fraction.slice(0, decimals).replace(/0+$/, "");
  if (!cut && fraction.replace(/0/g, "")) return `<0.${"0".repeat(decimals - 1)}1`;
  return cut ? `${whole}.${cut}` : whole!;
};
const coin = (chainId: number, value: bigint) => `${trim(formatUnits(value, 18))} ${getChain(chainId)?.nativeSymbol ?? "ETH"}`;
const token = (chainId: number, address: string, value: bigint) => {
  const known = knownEvmToken(chainId, address);
  return known ? `${trim(formatUnits(value, known.decimals), known.decimals)} ${known.symbol}` : `${value} units of ${short(address)}`;
};

/** How long, in words ("3 hours", "7 days"). */
export function durationText(seconds: number) {
  if (seconds >= 86_400) { const days = Math.round(seconds / 86_400); return `${days} day${days === 1 ? "" : "s"}`; }
  if (seconds >= 3_600) { const hours = Math.round(seconds / 3_600); return `${hours} hour${hours === 1 ? "" : "s"}`; }
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * The window only shows limits it can state exactly: a network it knows (so the coin is named) and tokens it knows (so the amount
 * has its decimals). Anything else is refused before the screen opens.
 */
export function permissionShowable(request: PermissionRequest): string | null {
  if (request.chains.some(c => !networkKnown(c.chainId))) return "PERMISSION_NETWORK_UNKNOWN";
  if (request.tokens.some(t => !knownEvmToken(t.chainId, t.address))) return "PERMISSION_TOKEN_UNKNOWN";
  return null;
}

/** One line per limit: networks with their coin caps, contracts, tokens. `spent` adds what is left. */
export function permissionLines(input: Pick<AppPermission, "chains" | "contracts" | "tokens"> & { spent?: AppPermission["spent"] }) {
  const left = (key: string, total: bigint) => input.spent ? total - (input.spent[key] ?? 0n) : null;
  return h("ul", { className: "permission-lines" },
    ...input.chains.map(c => {
      const rest = left(String(c.chainId), c.total);
      return h("li", {}, h("strong", {}, networkName(c.chainId)),
        h("small", { className: "note" }, `Up to ${coin(c.chainId, c.perTx)} a transaction, network fee included; ${coin(c.chainId, c.total)} in all${rest === null ? "" : ` (${coin(c.chainId, rest > 0n ? rest : 0n)} left)`}`));
    }),
    ...input.tokens.map(t => {
      const rest = left(`${t.chainId}:${t.address}`, t.total);
      return h("li", {}, h("strong", {}, `Send ${knownEvmToken(t.chainId, t.address)?.symbol ?? short(t.address)} on ${networkName(t.chainId)}`),
        h("small", { className: "note" }, `Up to ${token(t.chainId, t.address, t.perTx)} a transfer; ${token(t.chainId, t.address, t.total)} in all${rest === null ? "" : ` (${token(t.chainId, t.address, rest > 0n ? rest : 0n)} left)`}`));
    }),
    input.contracts.length
      ? h("li", {}, h("strong", {}, `${input.contracts.length} contract${input.contracts.length === 1 ? "" : "s"} only`),
        h("small", { className: "note address" }, input.contracts.join(", ")))
      : null);
}

/** What is never covered, said the same way on both screens. */
export const ALWAYS_ASKS = "Token approvals, permits, signatures, Solana and anything over these limits still ask you every time.";

/**
 * MAXXING's before-sign check in the wallet window (POST /v1/risk/presign): what a transaction grants and to whom, and the risk of
 * the token it trades, shown above Confirm. Warnings only: when the check is off, slow or unreachable the screen is as it was, and
 * nothing here signs, approves or skips a check. A danger asks for an "I understand" tick before Confirm works.
 * Sent: the network, the contract and the calldata (never the account, a key or the PIN), without credentials.
 */
import { API_URL } from "../registry";

type Fetcher = typeof fetch;
/** The most the confirm screen waits for the check; after that it shows what it has. */
export const PRESIGN_WAIT_MS = 2500;
const MAX_DATA_CHARS = 20_000;

export type Severity = "DANGER" | "WARN" | "INFO";
export type SafetyWarning = { code: string; severity: Severity; message: string };
export type SafetyView = { level: Severity; warnings: SafetyWarning[]; needsAck: boolean };
const SEVERITIES: readonly Severity[] = ["DANGER", "WARN", "INFO"];
const clean = (text: unknown, max: number) => typeof text === "string" ? text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

/**
 * Pure: the check's answer as the screen shows it, worst first, at most six short plain lines; null when there is nothing to show
 * (off, nothing found, or a malformed answer). The level comes from the warnings themselves.
 */
export function safetyView(answer: unknown): SafetyView | null {
  const a = answer as { warnings?: unknown; off?: unknown } | null;
  if (!a || typeof a !== "object" || a.off === true || !Array.isArray(a.warnings)) return null;
  const seen = new Set<string>(), warnings: SafetyWarning[] = [];
  for (const raw of a.warnings as { code?: unknown; severity?: unknown; message?: unknown }[]) {
    const severity = SEVERITIES.find(s => s === raw?.severity), message = clean(raw?.message, 280), code = clean(raw?.code, 40) || "WARNING";
    if (!severity || !message || seen.has(`${code}|${message}`)) continue;
    seen.add(`${code}|${message}`);
    warnings.push({ code, severity, message });
  }
  if (!warnings.length) return null;
  warnings.sort((x, y) => SEVERITIES.indexOf(x.severity) - SEVERITIES.indexOf(y.severity));
  return { level: warnings[0]!.severity, warnings: warnings.slice(0, 6), needsAck: warnings[0]!.severity === "DANGER" };
}

/** Pure: the style of a warning's level: red, amber, or muted. */
export const warningTone = (severity: Severity): "danger" | "warn" | "info" => severity === "DANGER" ? "danger" : severity === "WARN" ? "warn" : "info";

/** The check for one EVM transaction, or null (off, slow, failed). Never throws, never waits longer than `waitMs`. */
export async function presign(tx: { chainId: number; to?: string | null; data?: string | null; token?: string | null }, fetcher: Fetcher = fetch, waitMs = PRESIGN_WAIT_MS): Promise<SafetyView | null> {
  if (!Number.isSafeInteger(tx.chainId) || tx.chainId <= 0 || !(tx.to || tx.token)) return null;
  try {
    const body: Record<string, string> = { chainId: `eip155:${tx.chainId}` };
    if (tx.to) body.to = tx.to;
    if (tx.data && tx.data.length <= MAX_DATA_CHARS) body.data = tx.data;
    if (tx.token) body.token = tx.token;
    const response = await fetcher(`${API_URL}/v1/risk/presign`, {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(waitMs),
      headers: { "content-type": "application/json", "x-maxxing-surface": "wallet" }, body: JSON.stringify(body),
    });
    return response.ok ? safetyView(await response.json()) : null;
  } catch { return null; }
}

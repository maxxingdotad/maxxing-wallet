import { useState } from "react";
import { passwordRule, weakPassword } from "@maxxing/wallet-core/password";

/**
 * The web wallet's password: one for every wallet on this device (the wallet core's keyring, as in the browser extension). Letters,
 * numbers, words; at least 8 characters, or 10 digits. A passkey can open the wallet instead once it's set up.
 */
const MIN_DIGITS = 10;
export const WEB_PASSWORD_RULE = passwordRule(MIN_DIGITS);

/** Shows or hides what's typed, so a long password can be checked before it's used. */
function Field({ label, value, onChange, autoFocus, autoComplete, invalid, describedBy, disabled }: {
  label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean; autoComplete: string; invalid?: boolean; describedBy?: string; disabled?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return <label className="pw-field">{label}
    <span className="pw-input">
      <input type={shown ? "text" : "password"} value={value} autoFocus={autoFocus} autoComplete={autoComplete} autoCapitalize="none" spellCheck={false}
        aria-invalid={invalid || undefined} aria-describedby={describedBy} disabled={disabled} onChange={e => onChange(e.target.value)} />
      <button type="button" className="pw-eye" onClick={() => setShown(s => !s)} aria-label={shown ? "Hide password" : "Show password"}>{shown ? "Hide" : "Show"}</button>
    </span>
  </label>;
}

/** Asks for the wallet password. `onComplete` throws to keep the form open; the screen shows `error`. */
export function PasswordForm({ title, subtitle, error, submitLabel = "Continue", onComplete }: {
  title: string; subtitle?: string; error?: string; submitLabel?: string; onComplete: (password: string) => Promise<void>;
}) {
  const [value, setValue] = useState(""), [busy, setBusy] = useState(false);
  return <form className="pw-form" onSubmit={async event => {
    event.preventDefault();
    if (!value || busy) return;
    setBusy(true);
    try { await onComplete(value); } catch { /* the screen shows its own error */ } finally { setBusy(false); setValue(""); }
  }}>
    <h1>{title}</h1>
    {subtitle && <p>{subtitle}</p>}
    <Field label="Password" value={value} onChange={setValue} autoFocus autoComplete="current-password" invalid={!!error} describedBy="pw-note" disabled={busy} />
    <p id="pw-note" className="pw-note error" role="alert">{error ?? ""}</p>
    <button type="submit" className="primary" disabled={!value || busy}>{busy ? "Checking…" : submitLabel}</button>
  </form>;
}

/** Choosing a password: typed twice on one screen, with the strength rules as you type. */
export function NewPassword({ title, subtitle, submitLabel = "Continue", onPassword }: {
  title: string; subtitle?: string; submitLabel?: string; onPassword: (password: string) => Promise<void>;
}) {
  const [first, setFirst] = useState(""), [again, setAgain] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const weak = first ? weakPassword(first, MIN_DIGITS) : null;
  const mismatch = !!again && again !== first;
  const ready = !!first && !weak && first === again && !busy;
  return <form className="pw-form" onSubmit={async event => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true); setError("");
    try { await onPassword(first); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }}>
    <h1>{title}</h1>
    {subtitle && <p>{subtitle}</p>}
    <Field label="Password" value={first} onChange={setFirst} autoFocus autoComplete="new-password" invalid={!!weak} describedBy="pw-rule" />
    <p id="pw-rule" className={`pw-note${weak ? " error" : ""}`} role="status">{weak ?? WEB_PASSWORD_RULE}</p>
    <Field label="Repeat it" value={again} onChange={setAgain} autoComplete="new-password" invalid={mismatch} describedBy="pw-again" />
    <p id="pw-again" className="pw-note error" role="alert">{mismatch ? "They don't match yet." : error}</p>
    <button type="submit" className="primary" disabled={!ready}>{busy ? "Saving…" : submitLabel}</button>
  </form>;
}

import { useEffect, useState } from "react";
import { AlertTriangle, Info, ShieldAlert } from "lucide-react";
import { presign, warningTone, type SafetyView } from "../lib/safety";

type Check = Parameters<typeof presign>[0][number];

/**
 * The before-sign check for what a confirm screen shows: null until (and unless) MAXXING's check has something to say. `key` names
 * what is being confirmed, so a new request asks again and an answer for an old one is dropped. It never holds the screen: the
 * check gives up after a short wait.
 */
export function usePresign(checks: Check[] | null, key: string): SafetyView | null {
  const [view, setView] = useState<{ key: string; view: SafetyView | null } | null>(null);
  useEffect(() => {
    if (!checks?.length) return;
    let live = true;
    void presign(checks).then(v => { if (live) setView({ key, view: v }); });
    return () => { live = false; };
  }, [key]);
  return view?.key === key ? view.view : null;
}

/**
 * MAXXING's warnings above the confirm button: danger in red, a warning in amber, information muted. A danger adds an "I understand"
 * tick; the screen keeps Confirm off until it is ticked (`acknowledged`). Nothing shows when there is nothing to say.
 */
export function SafetyWarnings({ view, acknowledged, onAcknowledge }: { view: SafetyView | null; acknowledged: boolean; onAcknowledge: (v: boolean) => void }) {
  if (!view) return null;
  return <div className="safety" data-testid="safety-warnings" data-level={view.level}>
    {view.warnings.map((w, i) => {
      const tone = warningTone(w.severity);
      return <div key={i} className={`confirm-warn ${tone}`} role={tone === "danger" ? "alert" : undefined} data-code={w.code}>
        {tone === "danger" ? <ShieldAlert size={15} /> : tone === "warn" ? <AlertTriangle size={15} /> : <Info size={15} />}
        <span>{w.message}</span>
      </div>;
    })}
    {view.needsAck && <label className="safety-ack" data-testid="safety-ack">
      <input type="checkbox" checked={acknowledged} onChange={e => onAcknowledge(e.target.checked)} />
      <span>I understand the risk and still want to continue</span>
    </label>}
  </div>;
}

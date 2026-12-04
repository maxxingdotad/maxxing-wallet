/**
 * Live balances: tells a wallet screen when to read its balances again, without reading them all the time.
 *
 * - While the screen is shown, each network it shows is checked every `paceMs` with one cheap call (EVM: `eth_blockNumber`; only
 *   when a new block landed, the address's native balance and the token transfers *to* it in those blocks). A change is reported.
 * - Coming back to the screen (tab shown, window focused, app foregrounded) reports a change at once.
 * - Hidden, checks slow to `hiddenPaceMs` (0: they stop).
 * - A push from MAXXING's API (`push()`) reports a change at once. A push is a hint, never proof of funds: the screen reads the real
 *   balances, as for any other change.
 * - One check loop per network and address however many screens follow it, so opening more views never multiplies the calls.
 *
 * The watcher reports *that* something changed; reading the balances stays the screen's own job (its usual read).
 */

export type BalanceChangeReason = "block" | "push" | "focus";
/** `networkId` null: every network (a focus, or a push that didn't name one). */
export type BalanceChange = { address: string; networkId: string | null; reason: BalanceChangeReason };
/** One check: true when the address's balances may have changed since the last check. The first check only sets the baseline. */
export type BalanceProbe = () => Promise<boolean>;
export type BalanceTarget = { networkId: string; address: string; probe: () => BalanceProbe };
export type Visibility = { visible(): boolean; subscribe(onChange: (visible: boolean) => void): () => void };
type Timers = { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };

export type LiveBalanceSettings = {
  /** Off: no checks, no focus or push reports. */
  enabled: boolean;
  /** Between checks while shown. */
  paceMs: number;
  /** Between checks while hidden; 0 stops them. */
  hiddenPaceMs: number;
  /** Between checks on a network where MAXXING's API pushes changes for this address (the check is then only a backup). */
  coveredPaceMs: number;
};
export const DEFAULT_LIVE_BALANCES: LiveBalanceSettings = { enabled: true, paceMs: 6_000, hiddenPaceMs: 60_000, coveredPaceMs: 30_000 };
/** The fastest pace accepted, whatever a setting says. */
export const MIN_PACE_MS = 2_000;

/** The live-balance settings from MAXXING's public config (GET /v1/config `values`) for one surface, with safe bounds. */
export function liveBalanceSettings(values: Record<string, unknown> | null | undefined, surface?: "extension" | "walletFrame" | "web" | "mobile"): LiveBalanceSettings {
  const v = values ?? {};
  const on = (key: string) => v[key] !== false;
  const seconds = (key: string, fallback: number, zeroOk = false) => {
    const n = Number(v[key]);
    if (!Number.isFinite(n) || n < 0 || (n === 0 && !zeroOk)) return fallback;
    return n === 0 ? 0 : Math.max(MIN_PACE_MS, Math.round(n * 1000));
  };
  return {
    enabled: on("liveBalances.enabled") && (!surface || on(`liveBalances.${surface}`)),
    paceMs: seconds("liveBalances.paceSec", DEFAULT_LIVE_BALANCES.paceMs),
    hiddenPaceMs: seconds("liveBalances.hiddenPaceSec", DEFAULT_LIVE_BALANCES.hiddenPaceMs, true),
    coveredPaceMs: seconds("liveBalances.coveredPaceSec", DEFAULT_LIVE_BALANCES.coveredPaceMs),
  };
}

// ── Probes ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type RpcCall = (method: string, params: unknown[]) => Promise<unknown>;
/** keccak256("Transfer(address,address,uint256)"): ERC-20 (and ERC-721) transfers. */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** More blocks than this since the last check (a long sleep): report a change instead of asking for that many blocks' logs. */
export const MAX_LOG_RANGE = 500;
const hex = (value: unknown) => { try { return BigInt(String(value)); } catch { return null; } };

/**
 * An EVM address: one `eth_blockNumber` per check; after a new block, its native balance (any send from it, or coin to it, changes
 * that) and the Transfer logs to it in the new blocks (tokens arriving). A node that refuses logs still has the balance check.
 */
export function evmBalanceProbe(call: RpcCall, address: string): BalanceProbe {
  const owner = address.toLowerCase();
  const toTopic = `0x${owner.slice(2).padStart(64, "0")}`;
  let lastBlock: bigint | null = null, lastBalance: bigint | null = null, logsRefused = false;
  return async () => {
    const block = hex(await call("eth_blockNumber", []));
    if (block === null) return false;
    if (lastBlock === null) { lastBlock = block; lastBalance = hex(await call("eth_getBalance", [owner, "latest"]).catch(() => null)); return false; }
    if (block <= lastBlock) return false;
    const from = lastBlock + 1n;
    lastBlock = block;
    const balance = hex(await call("eth_getBalance", [owner, "latest"]).catch(() => null));
    const balanceMoved = balance !== null && lastBalance !== null && balance !== lastBalance;
    if (balance !== null) lastBalance = balance;
    if (balanceMoved) return true;
    if (block - from + 1n > BigInt(MAX_LOG_RANGE)) return true;
    if (logsRefused) return false;
    try {
      const logs = await call("eth_getLogs", [{ fromBlock: `0x${from.toString(16)}`, toBlock: `0x${block.toString(16)}`, topics: [TRANSFER_TOPIC, null, toTopic] }]);
      return Array.isArray(logs) && logs.length > 0;
    } catch { logsRefused = true; return false; }
  };
}

const SPL_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
/**
 * A Solana address: its SOL balance and its token accounts (both token programs), compared with the last check. Solana has no
 * cheap "new block" call worth making every 400 ms, so each check reads these three; the watcher runs Solana at twice the pace.
 */
export function solanaBalanceProbe(call: RpcCall, address: string): BalanceProbe {
  let last: string | null = null;
  return async () => {
    const [lamports, ...pages] = await Promise.all([
      call("getBalance", [address, { commitment: "confirmed" }]),
      ...SPL_PROGRAMS.map(programId => call("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]).catch(() => null)),
    ]);
    const parts = [`sol:${String((lamports as { value?: unknown } | null)?.value ?? "")}`];
    for (const page of pages) for (const item of ((page as { value?: unknown[] } | null)?.value ?? []) as any[]) {
      const info = item?.account?.data?.parsed?.info;
      if (info?.mint) parts.push(`${info.mint}:${info.tokenAmount?.amount ?? ""}`);
    }
    const now = parts.sort().join("|");
    const changed = last !== null && now !== last;
    last = now;
    return changed;
  };
}

// ── Visibility ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A browser page or extension window: shown while the document is visible; a focus counts as coming back. */
export function documentVisibility(doc: Document | undefined = typeof document === "undefined" ? undefined : document, win: Window | undefined = typeof window === "undefined" ? undefined : window): Visibility {
  return {
    visible: () => !doc || doc.visibilityState !== "hidden",
    subscribe(onChange) {
      if (!doc) return () => {};
      const changed = () => onChange(doc.visibilityState !== "hidden");
      const focused = () => onChange(true);
      doc.addEventListener("visibilitychange", changed);
      win?.addEventListener("focus", focused);
      return () => { doc.removeEventListener("visibilitychange", changed); win?.removeEventListener("focus", focused); };
    },
  };
}
const alwaysVisible: Visibility = { visible: () => true, subscribe: () => () => {} };

// ── The watcher ───────────────────────────────────────────────────────────────────────────────────────────────────────────
type Loop = { key: string; target: BalanceTarget; probe: BalanceProbe; followers: Set<Follower>; timer: unknown; busy: boolean; failures: number };
type Follower = { addresses: Set<string>; listener: (changes: BalanceChange[]) => void; pending: BalanceChange[]; flush: unknown };

const same = (a: string, b: string) => (a.startsWith("0x") ? a.toLowerCase() === b.toLowerCase() : a === b);
const norm = (address: string) => (address.startsWith("0x") ? address.toLowerCase() : address);

export type BalanceWatcher = {
  /**
   * Follows these networks and addresses until the returned function is called. Changes come in batches (`coalesceMs`).
   * `alsoAddresses`: addresses with no block check here that still get pushes and focus reads (e.g. Solana where no RPC is used).
   */
  watch(targets: BalanceTarget[], listener: (changes: BalanceChange[]) => void, alsoAddresses?: readonly string[]): () => void;
  /** A push from the API for this address (on one network, or all): reported to its followers at once. */
  push(address: string, networkId?: string | null): void;
  /** Networks where the API pushes this address's changes: their checks slow to `coveredPaceMs`. */
  cover(address: string, networkIds: readonly string[]): void;
  /** New settings (admin changed them): loops take the new pace from their next check. */
  configure(settings: Partial<LiveBalanceSettings>): void;
  readonly settings: LiveBalanceSettings;
  /** For status lines and tests: how many check loops run. */
  readonly loops: number;
  stop(): void;
};

export function createBalanceWatcher(options: { settings?: Partial<LiveBalanceSettings>; visibility?: Visibility; timers?: Timers; coalesceMs?: number; onError?: (networkId: string, error: unknown) => void } = {}): BalanceWatcher {
  let settings: LiveBalanceSettings = { ...DEFAULT_LIVE_BALANCES, ...options.settings };
  const visibility = options.visibility ?? alwaysVisible;
  const timers: Timers = options.timers ?? { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const coalesceMs = options.coalesceMs ?? 750;
  const loops = new Map<string, Loop>();
  const followers = new Set<Follower>();
  const covered = new Map<string, Set<string>>();
  let shown = visibility.visible();

  const report = (follower: Follower, change: BalanceChange) => {
    if (!follower.pending.some(p => p.networkId === change.networkId && same(p.address, change.address))) follower.pending.push(change);
    if (follower.flush) return;
    follower.flush = timers.set(() => {
      follower.flush = undefined;
      const batch = follower.pending.splice(0);
      if (batch.length && followers.has(follower)) { try { follower.listener(batch); } catch { /* the follower's own error */ } }
    }, coalesceMs);
  };
  const paceOf = (loop: Loop) => {
    if (!shown) return settings.hiddenPaceMs;
    const base = covered.get(norm(loop.target.address))?.has(loop.target.networkId) ? Math.max(settings.paceMs, settings.coveredPaceMs) : settings.paceMs;
    const solana = loop.target.networkId.startsWith("solana:") ? 2 : 1;
    // A network that keeps failing backs off (×2 per failure, up to ×8) instead of asking a node that is down every few seconds.
    return Math.max(MIN_PACE_MS, base) * solana * Math.min(8, 2 ** loop.failures);
  };
  const schedule = (loop: Loop, ms = paceOf(loop)) => {
    if (loop.timer) timers.clear(loop.timer);
    loop.timer = undefined;
    if (!settings.enabled || !loops.has(loop.key) || ms <= 0) return;
    loop.timer = timers.set(() => { loop.timer = undefined; void check(loop); }, ms);
  };
  const check = async (loop: Loop) => {
    if (loop.busy || !loops.has(loop.key)) return;
    loop.busy = true;
    try {
      const changed = await loop.probe();
      loop.failures = 0;
      if (changed) for (const f of loop.followers) report(f, { address: loop.target.address, networkId: loop.target.networkId, reason: "block" });
    } catch (error) {
      loop.failures += 1;
      options.onError?.(loop.target.networkId, error);
    } finally {
      loop.busy = false;
      schedule(loop);
    }
  };
  const stopVisibility = visibility.subscribe(next => {
    const cameBack = next && !shown;
    shown = next;
    if (next && settings.enabled) {
      // Back on screen (or focused): every follower reads once now, and the loops resume at the shown pace from a fresh check.
      for (const f of followers) for (const address of f.addresses) report(f, { address, networkId: null, reason: "focus" });
      if (cameBack) for (const loop of loops.values()) { schedule(loop, 0); void check(loop); }
    } else for (const loop of loops.values()) schedule(loop);
  });

  return {
    watch(targets, listener, alsoAddresses = []) {
      const follower: Follower = { addresses: new Set([...targets.map(t => norm(t.address)), ...alsoAddresses.map(norm)]), listener, pending: [], flush: undefined };
      followers.add(follower);
      const mine: Loop[] = [];
      for (const target of targets) {
        const key = `${target.networkId}|${norm(target.address)}`;
        let loop = loops.get(key);
        if (!loop) {
          loop = { key, target, probe: target.probe(), followers: new Set(), timer: undefined, busy: false, failures: 0 };
          loops.set(key, loop);
          // The first check sets the baseline at once; changes count from there.
          if (settings.enabled) void check(loop);
        }
        loop.followers.add(follower);
        mine.push(loop);
      }
      return () => {
        if (!followers.delete(follower)) return;
        if (follower.flush) timers.clear(follower.flush);
        for (const loop of mine) {
          loop.followers.delete(follower);
          if (!loop.followers.size) { loops.delete(loop.key); if (loop.timer) timers.clear(loop.timer); loop.timer = undefined; }
        }
      };
    },
    push(address, networkId = null) {
      if (!settings.enabled) return;
      const who = norm(address);
      for (const f of followers) if (f.addresses.has(who)) report(f, { address: who, networkId: networkId ?? null, reason: "push" });
    },
    cover(address, networkIds) {
      covered.set(norm(address), new Set(networkIds));
      for (const loop of loops.values()) if (same(loop.target.address, address) && !loop.busy && loop.timer) schedule(loop);
    },
    configure(next) {
      const wasEnabled = settings.enabled;
      settings = { ...settings, ...next };
      for (const loop of loops.values()) {
        if (!settings.enabled) schedule(loop, 0);
        else if (!wasEnabled) void check(loop);
        else if (!loop.busy) schedule(loop);
      }
    },
    get settings() { return settings; },
    get loops() { return loops.size; },
    stop() {
      stopVisibility();
      for (const loop of loops.values()) if (loop.timer) timers.clear(loop.timer);
      loops.clear();
      for (const f of followers) if (f.flush) timers.clear(f.flush);
      followers.clear();
    },
  };
}

// ── Following MAXXING's live endpoint over plain HTTPS ───────────────────────────────────────────────────────────────────
/** GET /v1/public/wallets/:address/live: whether pushes are on for this app, the pace, and the address's latest pushed change. */
export type LiveSignal = {
  enabled: boolean; paceMs: number; hiddenPaceMs: number; coveredPaceMs: number;
  /** Networks where the API is pushing this address's changes right now. */
  covered: string[];
  /** The latest push for the address (ms since epoch), or null. */
  changedAt: number | null;
  /** Recent pushes, newest first. */
  changes: { networkId: string; at: number }[];
};

/**
 * Asks the live endpoint every `paceMs` (or the hidden pace) while followed, for where a socket can't be used (the browser
 * extension's policy allows no WebSocket). Asking also tells the API the address is open, so its webhook watches it. A push newer
 * than the last one seen goes to `watcher.push`; the endpoint's settings go to `watcher.configure`.
 */
export function followLiveSignal(watcher: BalanceWatcher, address: string, read: (address: string) => Promise<LiveSignal | null>, options: { visibility?: Visibility; timers?: Timers } = {}) {
  const timers: Timers = options.timers ?? { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  const visibility = options.visibility ?? alwaysVisible;
  let seen: number | null | undefined, timer: unknown, stopped = false, asking = false;
  const tick = async () => {
    if (timer) timers.clear(timer);
    timer = undefined;
    if (asking || stopped) return;
    asking = true;
    const signal = await read(address).catch(() => null);
    asking = false;
    if (stopped) return;
    if (signal) {
      watcher.configure({ enabled: signal.enabled, paceMs: signal.paceMs, hiddenPaceMs: signal.hiddenPaceMs, coveredPaceMs: signal.coveredPaceMs });
      watcher.cover(address, signal.enabled ? signal.covered : []);
      if (seen !== undefined && signal.changedAt !== null && (seen === null || signal.changedAt > seen)) {
        const fresh = signal.changes.filter(c => seen === null || c.at > seen!);
        const networks = [...new Set(fresh.map(c => c.networkId))];
        if (networks.length) for (const networkId of networks) watcher.push(address, networkId); else watcher.push(address, null);
      }
      seen = signal.changedAt;
    }
    const s = watcher.settings;
    const wait = !s.enabled ? Math.max(60_000, s.paceMs) : visibility.visible() ? Math.max(MIN_PACE_MS, s.paceMs) : s.hiddenPaceMs;
    if (wait > 0) timer = timers.set(() => void tick(), wait);
  };
  // Back on screen: ask now rather than at the end of the hidden wait.
  const stopVisibility = visibility.subscribe(next => { if (next && !stopped) void tick(); });
  void tick();
  return () => { stopped = true; stopVisibility(); if (timer) timers.clear(timer); };
}

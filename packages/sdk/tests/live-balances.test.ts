import test from "node:test";
import assert from "node:assert/strict";
import {
  createBalanceWatcher, evmBalanceProbe, solanaBalanceProbe, followLiveSignal, liveBalanceSettings,
  DEFAULT_LIVE_BALANCES, MAX_LOG_RANGE, TRANSFER_TOPIC,
  type BalanceChange, type BalanceProbe, type LiveSignal, type Visibility,
} from "../src/live-balances";

const ADDR = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

/** Timers driven by hand: `run()` fires the earliest pending one. */
function fakeTimers() {
  let now = 0, nextId = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const timers = {
    set: (fn: () => void, ms: number) => { const id = nextId++; pending.set(id, { fn, ms }); return id; },
    clear: (handle: unknown) => { pending.delete(handle as number); },
  };
  return {
    timers, pending,
    get waits() { return [...pending.values()].map(p => p.ms); },
    /** Fires every pending timer whose wait is `ms` (or the earliest when omitted), then settles promises. */
    async fire(ms?: number) {
      const entries = [...pending.entries()].filter(([, p]) => ms === undefined || p.ms === ms);
      const chosen = ms === undefined ? entries.slice(0, 1) : entries;
      for (const [id, p] of chosen) { pending.delete(id); now += p.ms; p.fn(); }
      await flush();
    },
  };
}

function fakeVisibility(initial = true) {
  let visible = initial;
  const listeners = new Set<(v: boolean) => void>();
  const visibility: Visibility = { visible: () => visible, subscribe: l => { listeners.add(l); return () => { listeners.delete(l); }; } };
  return { visibility, set(next: boolean) { visible = next; for (const l of listeners) l(next); }, get subscribers() { return listeners.size; } };
}

/** A probe whose answers are queued: the first is the baseline. */
function scripted(answers: Array<boolean | Error>) {
  let calls = 0;
  const probe: BalanceProbe = async () => {
    const answer = answers[Math.min(calls, answers.length - 1)]!;
    calls += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { probe, get calls() { return calls; } };
}

const setup = (options: Parameters<typeof createBalanceWatcher>[0] = {}) => {
  const t = fakeTimers();
  const v = fakeVisibility();
  const watcher = createBalanceWatcher({ timers: t.timers, visibility: v.visibility, coalesceMs: 100, ...options });
  return { t, v, watcher };
};

// ── Watcher ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("the first check is only a baseline; a later true check reports a block change after the coalesce wait", async () => {
  const { t, watcher } = setup();
  const p = scripted([false, true]);
  const seen: BalanceChange[][] = [];
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], changes => seen.push(changes));
  await flush();
  assert.equal(p.calls, 1, "baseline check ran at once");
  assert.deepEqual(seen, []);
  assert.deepEqual(t.waits, [DEFAULT_LIVE_BALANCES.paceMs], "next check scheduled at the shown pace");
  await t.fire(DEFAULT_LIVE_BALANCES.paceMs);
  assert.equal(p.calls, 2);
  assert.deepEqual(seen, [], "batched: not delivered before coalesceMs");
  await t.fire(100);
  assert.deepEqual(seen, [[{ address: ADDR, networkId: "eip155:1", reason: "block" }]]);
});

test("a baseline that says true is still not reported when the probe itself returns false for it", async () => {
  const { t, watcher } = setup();
  const p = scripted([false, false, false]);
  const seen: BalanceChange[][] = [];
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], changes => seen.push(changes));
  await flush();
  await t.fire(DEFAULT_LIVE_BALANCES.paceMs);
  await t.fire(DEFAULT_LIVE_BALANCES.paceMs);
  assert.deepEqual(t.waits.includes(100), false);
  assert.deepEqual(seen, []);
});

test("two watch() calls on the same network and address share one loop and both get changes", async () => {
  const { t, watcher } = setup();
  let probes = 0;
  const p = scripted([false, true]);
  const target = { networkId: "eip155:1", address: ADDR, probe: () => { probes += 1; return p.probe; } };
  const a: BalanceChange[][] = [], b: BalanceChange[][] = [];
  const stopA = watcher.watch([target], c => a.push(c));
  const stopB = watcher.watch([{ ...target, address: ADDR.toUpperCase().replace("0X", "0x") }], c => b.push(c));
  await flush();
  assert.equal(watcher.loops, 1);
  assert.equal(probes, 1, "the probe was built once");
  assert.equal(p.calls, 1);
  await t.fire(DEFAULT_LIVE_BALANCES.paceMs);
  await t.fire(); await t.fire();
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  stopA();
  assert.equal(watcher.loops, 1, "still followed by B");
  stopB();
  assert.equal(watcher.loops, 0);
});

test("unsubscribing the last follower stops the loop and its timer", async () => {
  const { t, watcher } = setup();
  const p = scripted([false]);
  const stop = watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  assert.equal(t.pending.size, 1);
  stop();
  assert.equal(watcher.loops, 0);
  assert.equal(t.pending.size, 0);
  stop(); // a second call does nothing
  assert.equal(watcher.loops, 0);
});

test("hidden uses hiddenPaceMs; 0 stops checks; coming back reports focus and checks at once", async () => {
  const { t, v, watcher } = setup({ settings: { hiddenPaceMs: 40_000 } });
  const p = scripted([false, false, false, false]);
  const seen: BalanceChange[][] = [];
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], c => seen.push(c));
  await flush();
  assert.deepEqual(t.waits, [6_000]);
  v.set(false);
  assert.deepEqual(t.waits, [40_000], "rescheduled to the hidden pace");
  watcher.configure({ hiddenPaceMs: 0 });
  assert.deepEqual(t.waits, [], "hidden pace 0: no timer");
  const callsBefore = p.calls;
  v.set(true);
  await flush();
  assert.equal(p.calls, callsBefore + 1, "a fresh check on coming back");
  await t.fire(100);
  assert.deepEqual(seen, [[{ address: ADDR, networkId: null, reason: "focus" }]]);
  assert.deepEqual(t.waits, [6_000], "shown pace again");
});

test("hidden pace is used for the next check while hidden", async () => {
  const { t, v, watcher } = setup({ settings: { hiddenPaceMs: 90_000 } });
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  v.set(false);
  await t.fire(90_000);
  assert.deepEqual(t.waits, [90_000]);
});

test("a watcher that starts hidden checks the baseline then waits the hidden pace", async () => {
  const t = fakeTimers(), v = fakeVisibility(false);
  const watcher = createBalanceWatcher({ timers: t.timers, visibility: v.visibility, settings: { hiddenPaceMs: 0 } });
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  assert.equal(p.calls, 1);
  assert.deepEqual(t.waits, [], "no further checks while hidden with pace 0");
});

test("push(address, networkId) reaches only followers of that address, including alsoAddresses", async () => {
  const { t, watcher } = setup();
  const pa = scripted([false]), pb = scripted([false]);
  const a: BalanceChange[][] = [], b: BalanceChange[][] = [], c: BalanceChange[][] = [];
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => pa.probe }], x => a.push(x));
  watcher.watch([{ networkId: "eip155:1", address: OTHER, probe: () => pb.probe }], x => b.push(x));
  watcher.watch([], x => c.push(x), ["SoLaNaAdDr1111111111111111111111111111111", ADDR.toUpperCase().replace("0X", "0x")]);
  await flush();
  watcher.push(ADDR, "eip155:8453");
  await t.fire(100);
  assert.deepEqual(a, [[{ address: ADDR, networkId: "eip155:8453", reason: "push" }]]);
  assert.deepEqual(b, []);
  assert.deepEqual(c, [[{ address: ADDR, networkId: "eip155:8453", reason: "push" }]], "alsoAddresses followers get the push (EVM case-insensitive)");
  watcher.push("SoLaNaAdDr1111111111111111111111111111111");
  await t.fire(100);
  assert.deepEqual(c.at(-1), [{ address: "SoLaNaAdDr1111111111111111111111111111111", networkId: null, reason: "push" }]);
  watcher.push("solanaaddr1111111111111111111111111111111");
  await t.fire(100);
  assert.equal(c.length, 2, "Solana addresses are case-sensitive: a different case is another address");
});

test("pushes for the same address and network inside one batch are merged", async () => {
  const { t, watcher } = setup();
  const seen: BalanceChange[][] = [];
  watcher.watch([], c => seen.push(c), [ADDR]);
  watcher.push(ADDR, "eip155:1"); watcher.push(ADDR, "eip155:1"); watcher.push(ADDR, "eip155:10");
  await t.fire();
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.map(c => c.networkId), ["eip155:1", "eip155:10"]);
});

test("configure({enabled:false}) stops checks and pushes; enabling again checks at once", async () => {
  const { t, watcher } = setup();
  const p = scripted([false, true]);
  const seen: BalanceChange[][] = [];
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], c => seen.push(c));
  await flush();
  assert.equal(t.pending.size, 1);
  watcher.configure({ enabled: false });
  assert.equal(t.pending.size, 0, "timer cleared");
  watcher.push(ADDR, "eip155:1");
  assert.equal(t.pending.size, 0, "no push report while disabled");
  assert.deepEqual(seen, []);
  watcher.configure({ enabled: true });
  await flush();
  assert.equal(p.calls, 2, "an immediate check after re-enabling");
  await t.fire(100);
  assert.equal(seen.length, 1);
});

test("a watcher created disabled does not check at all", async () => {
  const { t, watcher } = setup({ settings: { enabled: false } });
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  assert.equal(p.calls, 0);
  assert.equal(t.pending.size, 0);
});

test("a failing probe backs off (pace doubles up to x8) and onError is told; success resets", async () => {
  const errors: string[] = [];
  const { t, watcher } = setup({ onError: (id) => errors.push(id) });
  const boom = new Error("down");
  const p = scripted([boom, boom, boom, boom, false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  assert.deepEqual(errors, ["eip155:1"]);
  assert.deepEqual(t.waits, [12_000]);
  await t.fire(); assert.deepEqual(t.waits, [24_000]);
  await t.fire(); assert.deepEqual(t.waits, [48_000]);
  await t.fire(); assert.deepEqual(t.waits, [48_000], "capped at x8");
  await t.fire(); // success
  assert.deepEqual(t.waits, [6_000], "back to the normal pace");
  assert.equal(errors.length, 4);
});

test("Solana networks run at twice the pace (half as often)", async () => {
  const { t, watcher } = setup();
  const p = scripted([false]);
  watcher.watch([{ networkId: "solana:mainnet", address: "So11111111111111111111111111111111111111112", probe: () => p.probe }], () => {});
  await flush();
  assert.deepEqual(t.waits, [12_000]);
});

test("pace never goes below the 2 s floor", async () => {
  const { t, watcher } = setup({ settings: { paceMs: 100 } });
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  assert.deepEqual(t.waits, [2_000]);
});

test("cover() makes a target use coveredPaceMs (when slower), and an uncovered one keeps the normal pace", async () => {
  const { t, watcher } = setup();
  const p = scripted([false]), q = scripted([false]);
  watcher.watch([
    { networkId: "eip155:1", address: ADDR, probe: () => p.probe },
    { networkId: "eip155:10", address: ADDR, probe: () => q.probe },
  ], () => {});
  await flush();
  assert.deepEqual(t.waits.sort(), [6_000, 6_000]);
  watcher.cover(ADDR.toUpperCase().replace("0X", "0x"), ["eip155:1"]);
  assert.deepEqual(t.waits.sort((x, y) => x - y), [6_000, 30_000], "covered network slows to coveredPaceMs");
  watcher.cover(ADDR, []);
  assert.deepEqual(t.waits.sort(), [6_000, 6_000], "cover cleared");
});

test("settings: configure changes the pace of idle loops; the getter shows the merged settings", async () => {
  const { t, watcher } = setup();
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {});
  await flush();
  watcher.configure({ paceMs: 9_000 });
  assert.deepEqual(t.waits, [9_000]);
  assert.equal(watcher.settings.paceMs, 9_000);
  assert.equal(watcher.settings.hiddenPaceMs, DEFAULT_LIVE_BALANCES.hiddenPaceMs);
});

test("a throwing listener does not break the watcher", async () => {
  const { t, watcher } = setup();
  const seen: BalanceChange[][] = [];
  watcher.watch([], () => { throw new Error("mine"); }, [ADDR]);
  watcher.watch([], c => seen.push(c), [ADDR]);
  watcher.push(ADDR);
  await t.fire(); await t.fire();
  assert.equal(seen.length, 1);
});

test("stop() clears every timer, loop and the visibility subscription", async () => {
  const { t, v, watcher } = setup();
  const p = scripted([false]);
  watcher.watch([{ networkId: "eip155:1", address: ADDR, probe: () => p.probe }], () => {}, [ADDR]);
  watcher.push(ADDR);
  await flush();
  assert.ok(t.pending.size > 0);
  watcher.stop();
  assert.equal(t.pending.size, 0);
  assert.equal(watcher.loops, 0);
  assert.equal(v.subscribers, 0);
});

// ── EVM probe ────────────────────────────────────────────────────────────────────────────────────────────────────────────
function fakeRpc(state: { block: number | string; balance?: bigint; logs?: unknown[] | Error; balanceError?: boolean }) {
  const calls: Array<{ method: string; params: unknown[] }> = [];
  const call = async (method: string, params: unknown[]) => {
    calls.push({ method, params });
    if (method === "eth_blockNumber") return typeof state.block === "number" ? `0x${state.block.toString(16)}` : state.block;
    if (method === "eth_getBalance") { if (state.balanceError) throw new Error("nope"); return `0x${(state.balance ?? 0n).toString(16)}`; }
    if (method === "eth_getLogs") { if (state.logs instanceof Error) throw state.logs; return state.logs ?? []; }
    throw new Error(`unexpected ${method}`);
  };
  return { call, calls, state };
}

test("evmBalanceProbe: the baseline reads block and balance and reports nothing", async () => {
  const rpc = fakeRpc({ block: 100, balance: 5n });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  assert.equal(await probe(), false);
  assert.deepEqual(rpc.calls.map(c => c.method), ["eth_blockNumber", "eth_getBalance"]);
  assert.deepEqual(rpc.calls[1]!.params, [ADDR, "latest"]);
});

test("evmBalanceProbe: the same block costs one call and says false", async () => {
  const rpc = fakeRpc({ block: 100 });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.calls.length = 0;
  assert.equal(await probe(), false);
  assert.deepEqual(rpc.calls.map(c => c.method), ["eth_blockNumber"]);
});

test("evmBalanceProbe: a new block with a moved balance is a change without asking for logs", async () => {
  const rpc = fakeRpc({ block: 100, balance: 5n });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.state.block = 101; rpc.state.balance = 6n;
  rpc.calls.length = 0;
  assert.equal(await probe(), true);
  assert.deepEqual(rpc.calls.map(c => c.method), ["eth_blockNumber", "eth_getBalance"]);
});

test("evmBalanceProbe: a new block, same balance, no logs: false (and a missed block is not asked again)", async () => {
  const rpc = fakeRpc({ block: 100, balance: 5n, logs: [] });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.state.block = 102;
  assert.equal(await probe(), false);
  assert.equal(await probe(), false);
  assert.equal(rpc.calls.filter(c => c.method === "eth_getLogs").length, 1);
});

test("evmBalanceProbe: Transfer logs to the address are a change, asked with the right topics and hex range", async () => {
  const rpc = fakeRpc({ block: 255, balance: 5n, logs: [{ transactionHash: "0xabc" }] });
  const probe = evmBalanceProbe(rpc.call, ADDR.toUpperCase().replace("0X", "0x"));
  await probe();
  rpc.state.block = 300;
  assert.equal(await probe(), true);
  const logs = rpc.calls.find(c => c.method === "eth_getLogs")!;
  assert.deepEqual(logs.params, [{ fromBlock: "0x100", toBlock: "0x12c", topics: [TRANSFER_TOPIC, null, `0x${"0".repeat(24)}${ADDR.slice(2)}`] }]);
  // the balance is asked for the lowercase address
  assert.equal(rpc.calls.find(c => c.method === "eth_getBalance")!.params[0], ADDR);
});

test("evmBalanceProbe: more than MAX_LOG_RANGE new blocks is a change without eth_getLogs", async () => {
  const rpc = fakeRpc({ block: 1_000, balance: 5n });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.state.block = 1_000 + MAX_LOG_RANGE + 1;
  rpc.calls.length = 0;
  assert.equal(await probe(), true);
  assert.equal(rpc.calls.some(c => c.method === "eth_getLogs"), false);
});

test("evmBalanceProbe: exactly MAX_LOG_RANGE new blocks still asks for logs", async () => {
  const rpc = fakeRpc({ block: 1_000, balance: 5n, logs: [] });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.state.block = 1_000 + MAX_LOG_RANGE;
  assert.equal(await probe(), false);
  assert.equal(rpc.calls.filter(c => c.method === "eth_getLogs").length, 1);
});

test("evmBalanceProbe: a node that refuses eth_getLogs gives false and is not asked again", async () => {
  const rpc = fakeRpc({ block: 100, balance: 5n, logs: new Error("method not allowed") });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  await probe();
  rpc.state.block = 101;
  assert.equal(await probe(), false);
  rpc.state.block = 102;
  assert.equal(await probe(), false);
  assert.equal(rpc.calls.filter(c => c.method === "eth_getLogs").length, 1);
  // the balance check still works afterwards
  rpc.state.block = 103; rpc.state.balance = 9n;
  assert.equal(await probe(), true);
});

test("evmBalanceProbe: an unreadable block number is no change; a failing balance read falls back to logs", async () => {
  const bad = fakeRpc({ block: "garbage" });
  assert.equal(await evmBalanceProbe(bad.call, ADDR)(), false);
  const rpc = fakeRpc({ block: 10, balanceError: true, logs: [{}] });
  const probe = evmBalanceProbe(rpc.call, ADDR);
  assert.equal(await probe(), false);
  rpc.state.block = 11;
  assert.equal(await probe(), true);
});

// ── Solana probe ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function solanaRpc(state: { lamports: number; tokens: Array<{ mint: string; amount: string }>; tokenFails?: boolean }) {
  return async (method: string) => {
    if (method === "getBalance") return { value: state.lamports };
    if (method === "getTokenAccountsByOwner") {
      if (state.tokenFails) throw new Error("x");
      return { value: state.tokens.map(t => ({ account: { data: { parsed: { info: { mint: t.mint, tokenAmount: { amount: t.amount } } } } } })) };
    }
    throw new Error(method);
  };
}

test("solanaBalanceProbe: baseline false; unchanged false; a token amount change is true; SOL change is true", async () => {
  const state = { lamports: 1_000, tokens: [{ mint: "MintA", amount: "5" }] };
  const probe = solanaBalanceProbe(solanaRpc(state), "So11111111111111111111111111111111111111112");
  assert.equal(await probe(), false);
  assert.equal(await probe(), false);
  state.tokens = [{ mint: "MintA", amount: "6" }];
  assert.equal(await probe(), true);
  assert.equal(await probe(), false, "the new state is the baseline");
  state.lamports = 999;
  assert.equal(await probe(), true);
  state.tokens = [...state.tokens, { mint: "MintB", amount: "1" }];
  assert.equal(await probe(), true, "a new token account");
});

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
test("liveBalanceSettings: defaults for missing, null or empty config", () => {
  assert.deepEqual(liveBalanceSettings(undefined), DEFAULT_LIVE_BALANCES);
  assert.deepEqual(liveBalanceSettings(null, "web"), DEFAULT_LIVE_BALANCES);
  assert.deepEqual(liveBalanceSettings({}, "mobile"), DEFAULT_LIVE_BALANCES);
});

test("liveBalanceSettings: master and surface switches turn it off (only an explicit false)", () => {
  assert.equal(liveBalanceSettings({ "liveBalances.enabled": false }, "web").enabled, false);
  assert.equal(liveBalanceSettings({ "liveBalances.web": false }, "web").enabled, false);
  assert.equal(liveBalanceSettings({ "liveBalances.web": false }, "mobile").enabled, true, "another surface is unaffected");
  assert.equal(liveBalanceSettings({ "liveBalances.web": false }).enabled, true, "no surface asked: only the master counts");
  assert.equal(liveBalanceSettings({ "liveBalances.extension": false }, "extension").enabled, false);
  assert.equal(liveBalanceSettings({ "liveBalances.walletFrame": false }, "walletFrame").enabled, false);
  assert.equal(liveBalanceSettings({ "liveBalances.enabled": "no" }, "web").enabled, true);
});

test("liveBalanceSettings: seconds become milliseconds with a 2 s floor; bad values fall back; hidden 0 is allowed", () => {
  const s = liveBalanceSettings({ "liveBalances.paceSec": 10, "liveBalances.hiddenPaceSec": 120, "liveBalances.coveredPaceSec": 45 });
  assert.deepEqual([s.paceMs, s.hiddenPaceMs, s.coveredPaceMs], [10_000, 120_000, 45_000]);
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": 0.5 }).paceMs, 2_000, "floor");
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": 1.4999 }).paceMs, 2_000);
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": "7" }).paceMs, 7_000, "numeric strings count");
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": 0 }).paceMs, DEFAULT_LIVE_BALANCES.paceMs, "0 is not allowed for the shown pace");
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": -5 }).paceMs, DEFAULT_LIVE_BALANCES.paceMs);
  assert.equal(liveBalanceSettings({ "liveBalances.paceSec": "abc" }).paceMs, DEFAULT_LIVE_BALANCES.paceMs);
  assert.equal(liveBalanceSettings({ "liveBalances.coveredPaceSec": 0 }).coveredPaceMs, DEFAULT_LIVE_BALANCES.coveredPaceMs);
  assert.equal(liveBalanceSettings({ "liveBalances.hiddenPaceSec": 0 }).hiddenPaceMs, 0, "hidden 0 stops the checks");
  assert.equal(liveBalanceSettings({ "liveBalances.hiddenPaceSec": 1 }).hiddenPaceMs, 2_000);
});

// ── followLiveSignal ─────────────────────────────────────────────────────────────────────────────────────────────────────
const signal = (over: Partial<LiveSignal> = {}): LiveSignal => ({ enabled: true, paceMs: 7_000, hiddenPaceMs: 50_000, coveredPaceMs: 31_000, covered: [], changedAt: null, changes: [], ...over });

test("followLiveSignal: the first signal sets the baseline; a newer changedAt pushes per network", async () => {
  const t = fakeTimers();
  const pushes: Array<[string, string | null | undefined]> = [];
  const configured: unknown[] = [], covers: unknown[] = [];
  const watcher: any = {
    settings: { enabled: true, paceMs: 7_000, hiddenPaceMs: 50_000, coveredPaceMs: 31_000 },
    configure: (s: unknown) => configured.push(s),
    cover: (a: string, n: string[]) => covers.push([a, n]),
    push: (a: string, n?: string | null) => pushes.push([a, n]),
  };
  const answers: Array<LiveSignal | null> = [
    signal({ changedAt: 1_000, changes: [{ networkId: "eip155:1", at: 1_000 }], covered: ["eip155:1"] }),
    signal({ changedAt: 1_000, changes: [{ networkId: "eip155:1", at: 1_000 }], covered: ["eip155:1"] }),
    signal({ changedAt: 3_000, changes: [{ networkId: "eip155:10", at: 3_000 }, { networkId: "eip155:8453", at: 2_000 }, { networkId: "eip155:1", at: 1_000 }] }),
    null,
    signal({ changedAt: 3_000, changes: [] }),
  ];
  let i = 0;
  const stop = followLiveSignal(watcher, ADDR, async () => answers[i++] ?? null, { timers: t.timers });
  await flush();
  assert.deepEqual(pushes, [], "first signal: baseline only");
  assert.deepEqual(configured[0], { enabled: true, paceMs: 7_000, hiddenPaceMs: 50_000, coveredPaceMs: 31_000 }, "configure gets the signal's pace");
  assert.deepEqual(covers[0], [ADDR, ["eip155:1"]]);
  assert.deepEqual(t.waits, [7_000]);
  await t.fire();
  assert.deepEqual(pushes, [], "same changedAt: nothing");
  await t.fire();
  assert.deepEqual(pushes, [[ADDR, "eip155:10"], [ADDR, "eip155:8453"]], "only changes newer than the last seen, one push per network");
  await t.fire(); // null answer changes nothing
  await t.fire();
  assert.equal(pushes.length, 2);
  stop();
  assert.equal(t.pending.size, 0);
});

test("followLiveSignal: a first signal with no push, then a push, is reported (seen null)", async () => {
  const t = fakeTimers();
  const pushes: unknown[] = [];
  const watcher: any = { settings: { enabled: true, paceMs: 6_000, hiddenPaceMs: 0, coveredPaceMs: 30_000 }, configure() {}, cover() {}, push: (a: string, n: unknown) => pushes.push([a, n]) };
  const answers = [signal({ changedAt: null }), signal({ changedAt: 5, changes: [] })];
  let i = 0;
  followLiveSignal(watcher, ADDR, async () => answers[i++] ?? null, { timers: t.timers });
  await flush();
  await t.fire();
  assert.deepEqual(pushes, [[ADDR, null]], "a push that names no network goes to every network");
});

test("followLiveSignal: disabled signal uncovers networks and waits at least a minute; hidden uses the hidden pace (0 stops)", async () => {
  const t = fakeTimers(), v = fakeVisibility();
  const covers: unknown[] = [];
  const watcher: any = { settings: { enabled: false, paceMs: 6_000, hiddenPaceMs: 0, coveredPaceMs: 30_000 }, configure() {}, cover: (a: string, n: string[]) => covers.push(n), push() {} };
  followLiveSignal(watcher, ADDR, async () => signal({ enabled: false, covered: ["eip155:1"] }), { timers: t.timers, visibility: v.visibility });
  await flush();
  assert.deepEqual(covers, [[]]);
  assert.deepEqual(t.waits, [60_000]);

  const t2 = fakeTimers(), v2 = fakeVisibility(false);
  const hiddenWatcher: any = { settings: { enabled: true, paceMs: 6_000, hiddenPaceMs: 0, coveredPaceMs: 30_000 }, configure() {}, cover() {}, push() {} };
  followLiveSignal(hiddenWatcher, ADDR, async () => signal(), { timers: t2.timers, visibility: v2.visibility });
  await flush();
  assert.deepEqual(t2.waits, [], "hidden pace 0: no more asking");
  v2.set(true); // back on screen: ask now
  await flush();
  assert.deepEqual(t2.waits, [6_000]);
});

test("followLiveSignal drives a real watcher: configure gets the pace and the push reaches followers", async () => {
  const t = fakeTimers();
  const watcher = createBalanceWatcher({ timers: t.timers, coalesceMs: 100 });
  const seen: BalanceChange[][] = [];
  watcher.watch([], c => seen.push(c), [ADDR]);
  const answers = [signal({ paceMs: 8_000 }), signal({ paceMs: 8_000, changedAt: 9, changes: [{ networkId: "eip155:1", at: 9 }] })];
  let i = 0;
  followLiveSignal(watcher, ADDR, async () => answers[i++] ?? null, { timers: t.timers });
  await flush();
  assert.equal(watcher.settings.paceMs, 8_000);
  assert.equal(watcher.settings.coveredPaceMs, 31_000);
  await t.fire(8_000);
  await t.fire(100);
  assert.deepEqual(seen, [[{ address: ADDR, networkId: "eip155:1", reason: "push" }]]);
});

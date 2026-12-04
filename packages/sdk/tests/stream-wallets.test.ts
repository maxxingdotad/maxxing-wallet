import test from "node:test";
import assert from "node:assert/strict";
import { createStream } from "../src/stream";

const TOKEN = "eip155:8453:0x1111111111111111111111111111111111111111";
const W1 = "0xAbCdEf0000000000000000000000000000000001";
const W2 = "0xAbCdEf0000000000000000000000000000000002";
const SOL = "So11111111111111111111111111111111111111112";

function fakes() {
  const sockets: any[] = [];
  const open = (url: string) => {
    const socket: any = { url, readyState: 0, sent: [] as any[], closed: false, onopen: null, onclose: null, onmessage: null, onerror: null,
      send(data: string) { this.sent.push(JSON.parse(data)); }, close() { this.closed = true; } };
    sockets.push(socket);
    return socket;
  };
  const pending: { fn: () => void; ms: number }[] = [];
  const timers = { set: ((fn: () => void, ms: number) => { pending.push({ fn, ms }); return pending.length as never; }) as never, clear: (() => {}) as never };
  const up = (socket: any) => { socket.readyState = 1; socket.onopen?.({}); };
  const say = (socket: any, message: unknown) => socket.onmessage?.({ data: JSON.stringify(message) });
  return { sockets, open, timers, pending, up, say };
}

test("watchWallets sends watch with lowercased EVM wallets on open; Solana keeps its case", () => {
  const f = fakes();
  const stream = createStream("wss://api.test/v1/public/stream", f.open, f.timers);
  stream.watchWallets([W1, SOL], {});
  f.up(f.sockets[0]);
  assert.deepEqual(f.sockets[0].sent, [{ op: "watch", wallets: [W1.toLowerCase(), SOL] }]);
});

test("a balances message reaches only the listener of that wallet (any case), with its chain", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  const a: unknown[] = [], b: unknown[] = [];
  stream.watchWallets([W1], { onBalances: c => a.push(c) });
  stream.watchWallets([W2], { onBalances: c => b.push(c) });
  f.up(f.sockets[0]);
  f.say(f.sockets[0], { type: "balances", wallet: W1.toLowerCase(), chainId: "eip155:8453" });
  f.say(f.sockets[0], { type: "balances", wallet: W2.toUpperCase().replace("0X", "0x") });
  f.say(f.sockets[0], { type: "balances", wallet: "0x" + "9".repeat(40), chainId: "eip155:1" });
  f.say(f.sockets[0], { type: "balances", chainId: "eip155:1" });
  assert.deepEqual(a, [{ wallet: W1.toLowerCase(), chainId: "eip155:8453" }]);
  assert.deepEqual(b, [{ wallet: W2.toUpperCase().replace("0X", "0x"), chainId: null }]);
});

test("a token-only listener never gets balances messages, and a throwing wallet listener is isolated", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  let tokenCalls = 0;
  const seen: unknown[] = [];
  stream.subscribe([TOKEN], { onPrice: () => { tokenCalls += 1; }, onTrades: () => { tokenCalls += 1; }, onBalances: () => { tokenCalls += 1; } });
  stream.watchWallets([W1], { onBalances: () => { throw new Error("mine"); } });
  stream.watchWallets([W1], { onBalances: c => seen.push(c) });
  f.up(f.sockets[0]);
  f.say(f.sockets[0], { type: "balances", wallet: W1, chainId: null });
  assert.equal(tokenCalls, 0);
  assert.equal(seen.length, 1);
});

test("unsubscribing sends unwatch for wallets nobody else follows, and keeps shared ones", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  const stopA = stream.watchWallets([W1, W2], {});
  const stopB = stream.watchWallets([W1], {});
  f.up(f.sockets[0]);
  stopA();
  assert.deepEqual(f.sockets[0].sent.at(-1), { op: "unwatch", wallets: [W2.toLowerCase()] });
  assert.equal(f.sockets[0].closed, false);
  stopB();
  assert.deepEqual(f.sockets[0].sent.at(-1), { op: "unwatch", wallets: [W1.toLowerCase()] });
  assert.equal(f.sockets[0].closed, true, "the last listener closes the connection");
  stopB(); // a second call does nothing
});

test("wallets are watched again after a reconnect, together with tokens", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  stream.subscribe([TOKEN], {});
  stream.watchWallets([W1], {});
  f.up(f.sockets[0]);
  assert.deepEqual(f.sockets[0].sent, [{ op: "subscribe", tokens: [TOKEN] }, { op: "watch", wallets: [W1.toLowerCase()] }]);
  f.sockets[0].readyState = 3; f.sockets[0].onclose?.({});
  assert.equal(f.pending[0]!.ms, 1000);
  f.pending.shift()!.fn();
  f.up(f.sockets[1]);
  assert.deepEqual(f.sockets[1].sent, [{ op: "subscribe", tokens: [TOKEN] }, { op: "watch", wallets: [W1.toLowerCase()] }]);
});

test("token subscriptions are unaffected: no watch op without wallets, no unwatch on token unsubscribe", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  const stop = stream.subscribe([TOKEN], {});
  f.up(f.sockets[0]);
  assert.deepEqual(f.sockets[0].sent, [{ op: "subscribe", tokens: [TOKEN] }]);
  stream.watchWallets([W1], {});
  assert.deepEqual(f.sockets[0].sent.at(-1), { op: "watch", wallets: [W1.toLowerCase()] });
  stop();
  assert.equal(f.sockets[0].sent.some((m: any) => m.op === "unwatch"), false);
  assert.deepEqual(f.sockets[0].sent.at(-1), { op: "unsubscribe", tokens: [TOKEN] });
  assert.equal(f.sockets[0].closed, false, "the wallet listener keeps the connection");
});

test("at most 10 wallets are watched per connection", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  const many = Array.from({ length: 14 }, (_, i) => `0x${i.toString(16).padStart(40, "0")}`);
  stream.watchWallets(many, {});
  f.up(f.sockets[0]);
  assert.equal(f.sockets[0].sent[0].wallets.length, 10);
});

test("a wallet followed after the socket is open is watched at once", () => {
  const f = fakes();
  const stream = createStream("wss://x", f.open, f.timers);
  stream.subscribe([TOKEN], {});
  f.up(f.sockets[0]);
  f.sockets[0].sent.length = 0;
  stream.watchWallets([W1], {});
  assert.ok(f.sockets[0].sent.some((m: any) => m.op === "watch" && m.wallets[0] === W1.toLowerCase()));
});

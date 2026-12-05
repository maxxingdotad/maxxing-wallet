import { test } from "node:test";
import assert from "node:assert/strict";
import { callsStatus, type CallsRecord, type CallsReceipt } from "../src/lib/batch-status";

const receipt = (status: "0x1" | "0x0", n: number): CallsReceipt => ({ status, transactionHash: `0x${String(n).repeat(64)}`, blockHash: `0x${"a".repeat(64)}`, blockNumber: "0x1", gasUsed: "0x5208", logs: [] });
const base: CallsRecord = { id: "0xabc", origin: "https://site.example", chainId: 8453, total: 2, hashes: [], receipts: [], done: false, stopped: false };

test("a batch reports EIP-5792 status codes for every way it can end", () => {
  assert.equal(callsStatus(base, true).status, 100, "running while its window is open");
  assert.equal(callsStatus(base, false).status, 400, "window gone before anything was sent: nothing sent");
  assert.equal(callsStatus({ ...base, hashes: ["0x1"], receipts: [receipt("0x0", 1)], stopped: true }, true).status, 500, "the only call sent failed");
  assert.equal(callsStatus({ ...base, hashes: ["0x1"], receipts: [receipt("0x1", 1)], stopped: true }, true).status, 600, "first landed, then stopped");
  assert.equal(callsStatus({ ...base, hashes: ["0x1"], receipts: [], stopped: false }, false).status, 600, "sent, then the window closed: maybe partly done");
  const done = callsStatus({ ...base, hashes: ["0x1", "0x2"], receipts: [receipt("0x1", 1), receipt("0x1", 2)], done: true }, false);
  assert.deepEqual([done.status, done.atomic, done.chainId, done.receipts.length], [200, false, "0x2105", 2]);
});

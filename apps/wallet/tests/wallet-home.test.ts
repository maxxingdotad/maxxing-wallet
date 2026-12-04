import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readPortfolio, shortAmount } from "../src/window/wallet-home";

test("amounts are short and exact enough to read", () => {
  assert.equal(shortAmount("1234567890000000000", 18), "1.2345");
  assert.equal(shortAmount("1000000", 6), "1");
  assert.equal(shortAmount("5", 18), "<0.0001");
  assert.equal(shortAmount("0", 18), "0");
  assert.equal(shortAmount("123456789", 0), "123,456,789");
  assert.equal(shortAmount("not a number", 18), "—");
});

test("holdings from both addresses, largest value first; an address that can't be read marks the list incomplete", async () => {
  const fetcher = (async (url: string) => {
    if (url.includes("/0xabc")) return new Response(JSON.stringify({ available: true, holdings: { items: [
      { chainId: "eip155:8453", token: "0x0000000000000000000000000000000000000000", symbol: "ETH", name: "Ether", balanceRaw: "500000000000000000", decimals: 18, balanceUsd: "850.00" },
      { chainId: "eip155:8453", token: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", name: "USD Coin", imageUrl: "javascript:alert(1)", balanceRaw: "12000000", decimals: 6, balanceUsd: "12.00" },
      { chainId: "eip155:8453", token: "0xbad", symbol: "BAD", balanceRaw: "x", decimals: 18, balanceUsd: "1" },
    ] } }), { status: 200 });
    return new Response("nope", { status: 503 });
  }) as unknown as typeof fetch;
  const portfolio = await readPortfolio({ evm: "0xabc", solana: "Sol111" }, fetcher);
  assert.deepEqual(portfolio.holdings.map(h => h.symbol), ["ETH", "USDC"], "unreadable rows are dropped");
  assert.equal(portfolio.holdings[0]!.native, true);
  assert.equal(portfolio.holdings[0]!.amount, "0.5");
  assert.equal(portfolio.holdings[1]!.imageUrl, null, "only https images");
  assert.equal(portfolio.totalUsd, "862.00");
  assert.equal(portfolio.complete, false, "the Solana read failed");
});

test("the wallet screen opens only for a connected wallet and signs nothing", () => {
  const main = readFileSync(new URL("../src/window/main.ts", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/window/wallet-home.ts", import.meta.url), "utf8");
  const connectedCheck = main.indexOf("const connected = approvalFor(active.id, app.id, origin);");
  const openBranch = main.indexOf('if (request.method === "wallet.open")');
  assert.ok(connectedCheck > 0 && openBranch > connectedCheck, "wallet.open is handled after the app is connected");
  assert.doesNotMatch(home, /signing\.|vault\./, "the wallet screen never touches keys");
});

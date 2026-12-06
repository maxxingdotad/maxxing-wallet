# Changelog

`@maxxing/wallet-sdk` follows semantic versioning: a major version (x.0.0) may change an API, a minor version (1.x.0) adds to it,
and a patch (1.0.x) only fixes.

Every change ships as a new version. The script-tag build at `https://developers.maxxing.ad/sdk/<version>/` never changes once
published, and stays online. `https://developers.maxxing.ad/sdk/v1/` always serves the newest 1.x build, and may include new
networks before they reach a numbered release; each such update is then released as a patch, so pinned versions can take it.

Versioning policy: https://developers.maxxing.ad/versioning

## 1.3.0 (2026-12-06)

### Data

- `TokenType` is `"unified" | "omnichain"`, the values the Data API sends: how a MAXXING coin launched, on one network or as the
  same coin on several. The API no longer sends the earlier values (`standard`, `split`, `dividend`, `social`, `basket`, `pve`),
  so code that still compares against them gets a type error, pointing at checks that can no longer match.

### Networks

- Sepolia's explorer link is `https://sepolia.etherscan.io`, and an RPC that no longer answers is dropped from its list.

### Docs

- The trade widget's earnings: on EVM networks with MAXXING contracts, the trader records the invite on chain with one gas-free
  signature, and the contracts pay your earnings wallet the referrers' share of the protocol fee on their MAXXING coin trades.

## 1.2.0 (2026-12-06)

### Data

- Wallet PnL on the Data API client:
  - `data.wallet(address).portfolio(query)`: totals across every chain and each position's cost basis, average cost, realized and
    unrealized PnL, first buy and holding time.
  - `data.wallet(address).pnl()` and `.labels()`: a wallet's PnL page (per chain, best positions, recent trades) and its labels.
  - `data.topTraders(ref)` and `data.holderPnl(ref)`: a token's most profitable wallets, and its holders with their PnL.
- New exported types: `WalletPortfolio`, `WalletPnl`, `PnlPosition`, `PnlSummary`, `WalletLabel`, `TokenWalletPnl`.
- `Holder` has `kind` ("trader" or "creatorLock") and `lock` (`creator`, `unlockAt`, `vestEnd`): a token's holder list marks the box
  holding the creator's locked first buy instead of showing it as a trader. `data.holderPnl(ref)` rows carry the same two fields.
- `WalletBalances.source` is always `"maxxing"`: every balance comes from MAXXING's own index.

## 1.1.1 (2026-12-05)

### Sign-in

- `formatSignInMessage` refuses any field that contains a line break (EIP-4361 allows one statement line), so a message can't
  be written that reads differently from the fields it was built from.

## 1.1.0 (2026-12-05)

### Data

- New calls on the Data API client, matching the MAXXING Data API's endpoints:
  - `data.stats(ref)`: price change, buys and sells, volume, buyers and sellers per window (5m to 24h), ATH and holders.
  - `data.pairs(ref)` and `data.traders(ref)`: a token's pools, and its top wallets by profit.
  - `data.security(ref)`: a 0–100 token score with its risk flags.
  - `data.clusters(ref, { at })`: top holders linked by shared funders, direct transfers or same-block buys.
  - `data.indexStatus(ref)` and `data.triggerIndex(ref)`: a token's transfer-history indexing, and a request to index it.
  - `data.pulse()`, `data.signals()`, `data.launchpads()`, `data.tokensBatch(refs)`, `data.filterTokens(query)` and
    `data.topWallets(query)`.
  - `data.wallet(address).trades()` and `.profile()`: a wallet's swap history and trading report card.
  - `data.webhooks.list()`, `.create()` and `.delete()`: price and large-trade alerts (server only, with the app's secret).
- `data.holders(ref)` also returns `holderCount`, and each holder's cost basis and profit.
- New exported types: `TokenStats`, `TokenStatsWindow`, `TokenPair`, `TokenTrader`, `TokenSecurity`.

### Docs

- Going live: a new app works on localhost at once (test mode) and goes live as soon as one of its https websites is verified
  in the dashboard (a DNS TXT record or `/.well-known/maxxing.txt`).
- `chains` is optional in the examples: by default the wallet offers every mainnet MAXXING supports.
- Runnable starters for React, Next.js, Expo and Node in this repository's `examples/` folder.

## 1.0.0 (2026-12-05)

First release, built and published from https://github.com/maxxingdotad/maxxing-wallet with npm provenance: the npm page links
the exact commit and workflow run, and `npm audit signatures` checks it.

### Wallet

- An EIP-1193 provider announced with EIP-6963, a Solana Wallet Standard wallet, and the wallet window transport.
- A connect button and the `<maxxing-connect>` element.
- `wallet.openWallet()`: the person's wallet over your page, with their holdings on every network and their addresses to receive.
- `openBuy()` and `openWallet({ view: "buy" | "receive" })`: buy crypto with a card or bank at Transak's, MoonPay's or Coinbase's
  own checkout, sent to the person's wallet. Your app can turn it off at developers.maxxing.ad.
- `wallet.requestPermissions()` and `revokePermissions()`: EVM transactions signed without a prompt within limits the person
  accepts (networks with caps, listed contracts, token-transfer caps, up to 7 days). Approvals, permits, messages and Solana
  always ask.
- `sponsorGas`: contract calls that send no coin run gas-free from your app's prepaid balance, within your caps.
- The trade widget (`wallet.mountTradeWidget`).

### Sign-in

- Social sign-in (Google, Apple, X, Telegram, TikTok, Discord, GitHub and more, plus email with a 6-digit code) with identity
  tokens.
- Sign-in with a browser wallet (any EIP-6963 wallet), and `wallet.linkWallet()` to add one to a signed-in account.

### Data

- The Data API client with the live stream: prices, charts, trades, holders and balances.
- Balance changes: `data.wallet(address).onBalanceChange(listener)` calls back when MAXXING sees a transfer in or out of the
  wallet. `createBalanceWatcher` with `evmBalanceProbe` and `solanaBalanceProbe` checks the networks you show for new blocks.

### React and frameworks

- A React provider and hooks (`useMaxxing()`), marked `"use client"` for the Next.js App Router.

### Server

- `createSignIn`, `verifySignIn` (nonce required), `verifyIdentityToken` and `verifyWebhook`, with the `user.signed_in` webhook.
- `browserRpcOrigins()`: the public RPC origins the SDK reads from, for your Content-Security-Policy.

### Errors

- Every `ProviderRpcError` has a stable `reason` next to its EIP-1193 number; `errorReason(error)` reads it, and
  `WALLET_ERROR_REASONS` lists them all (also on developers.maxxing.ad/errors).

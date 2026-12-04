# Changelog

`@maxxing/wallet-sdk` follows semantic versioning: a major version (x.0.0) may change an API, a minor version (1.x.0) adds to it,
and a patch (1.0.x) only fixes.

Every change ships as a new version. The script-tag build at `https://developers.maxxing.ad/sdk/<version>/` never changes once
published, and stays online. `https://developers.maxxing.ad/sdk/v1/` always serves the newest 1.x build, and may include new
networks before they reach a numbered release; each such update is then released as a patch, so pinned versions can take it.

Versioning policy: https://developers.maxxing.ad/versioning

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

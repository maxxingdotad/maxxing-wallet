# Self-custody in the MAXXING wallet

The MAXXING wallet is **self-custodial**. Your recovery phrase and private keys are created on your device, kept there encrypted,
and used there to sign. **MAXXING never has your keys** and holds no copy it could restore. By default, nothing is signed until
you approve it on the wallet's own approval screen.

This page explains how that works, what still depends on MAXXING, and how to check each claim yourself. It covers the web wallet
at `wallet.maxxing.ad`: [`apps/wallet`](../apps/wallet) and [`packages/core`](../packages/core). File links point into this
repository.

- [How your keys are made](#how-your-keys-are-made)
- [Where they are kept](#where-they-are-kept)
- [You approve every signature](#you-approve-every-signature)
- [What leaves your device](#what-leaves-your-device)
- [What MAXXING cannot do](#what-maxxing-cannot-do)
- [What still depends on MAXXING](#what-still-depends-on-maxxing)
- [How to check it yourself](#how-to-check-it-yourself)

## How your keys are made

- **Entropy.** A new wallet starts as a 12-word BIP-39 recovery phrase (128 bits), drawn from the browser's cryptographic random
  number generator (`crypto.getRandomValues`, through `@scure/bip39`).
  [`packages/core/src/derive.ts`](../packages/core/src/derive.ts)
- **Keys.** Both keys come from that one phrase: the EVM key at `m/44'/60'/0'/0/0` (BIP-32, secp256k1) and the Solana key at
  `m/44'/501'/0'/0'` (SLIP-0010, ed25519). Any wallet that uses these standard paths restores the same addresses from the phrase.
  The seed and intermediate keys are overwritten with zeros after use.
- **Restore.** Entering your phrase on a new device derives the same keys there. Nothing is fetched from MAXXING to do it. An
  encrypted backup file made by an earlier version of the wallet still restores, with the password chosen for that file; the
  wallet no longer creates these files.

## Where they are kept

Everything below lives in your browser's storage for `wallet.maxxing.ad` (localStorage and IndexedDB), on your device only.
[`packages/core/src/vault.ts`](../packages/core/src/vault.ts),
[`packages/core/src/device-session.ts`](../packages/core/src/device-session.ts)

| What | How it is protected |
| --- | --- |
| Recovery phrase | Encrypted with AES-256-GCM under a random 256-bit **data key** made for this wallet. The ciphertext is bound (as additional authenticated data) to the wallet's id and both addresses, so it can't be moved onto another wallet. |
| Master key (keyring), password copy | One random master key for the device. It is wrapped with AES-256-GCM under a key derived from your **password**: PBKDF2-HMAC-SHA-256, 600,000 iterations, random salt. One password opens every wallet on the device. The password itself is never stored. |
| Data key | Wrapped with AES-256-GCM under the master key. |
| Data key, passkey copy (optional) | The wallet's data key, wrapped with AES-256-GCM under a key derived from your **passkey's PRF output** (WebAuthn with user verification required: Face ID, Touch ID, Windows Hello or a security key), through HKDF-SHA-256 bound to the wallet and the credential. |
| Data key and master key, "stay signed in" copies | Each wrapped with AES-256-GCM under a **non-extractable** key the browser keeps in IndexedDB. Page code can use this key but can never read it out. Signing out deletes it. |
| Keys while the wallet is open | In memory only, inside the wallet's page. When you sign out, switch wallets or close the page, the key bytes are overwritten with zeros and released. The phrase is a JavaScript string, which can't be overwritten; it is released and left for the browser to reclaim. |

When you choose the password it must have at least 8 characters, or at least 10 if it is only digits, and common or easy-to-guess
passwords are refused. A passkey is offered right after you create or restore a wallet. The password always works. If you forget
it, restore with your recovery phrase.

A wrong password doesn't make the next try wait. Every try costs the full key derivation (600,000 PBKDF2 rounds). You are never
locked out.

**What the password protects, and what it doesn't.** The password keeps the wallet closed to someone who uses your browser after
you sign out. It does not stop an attacker who has already copied your browser's storage: they can guess passwords offline, at a
cost of 600,000 PBKDF2 rounds per try, so how long it takes depends on how strong your password is. Choose a long, unique one,
keep your device and browser profile secure, and keep your recovery phrase offline. A passkey adds a hardware-backed way in, but
the password copy always remains.

## You approve every signature

By default, every signing request, whether from maxxing.ad or any other site, opens the wallet's approval screen first. The screen
shows who is asking and what the request does in plain words: the network, the amounts and the highest fee it can cost. It warns
about risks such as unlimited token approvals or a sign-in message meant for a different site. Nothing is signed until you press
Approve, and Decline signs nothing.

What is signed is exactly what was shown. A transaction is checked field by field before it is displayed, and a request the
screen can't show faithfully is refused.
[`apps/wallet/src/consent.ts`](../apps/wallet/src/consent.ts),
[`packages/core/src/review.ts`](../packages/core/src/review.ts)

**Trades on maxxing.ad.** Buys, sells and launches on maxxing.ad sign with no wallet screen, while the wallet is open, when the
wallet itself recognizes them as MAXXING trades (MAXXING's router orders, or gas-free batches that only pay Relay and MAXXING's fee
wallet) and they fit a daily limit in dollar coins. The contracts and the limit come from MAXXING's API, read by the wallet itself.
Anything else from maxxing.ad, and everything from other sites, shows the screen first. "Ask me before every trade", in the
wallet's own settings, makes every trade ask; it is stored per wallet on your device, and nothing maxxing.ad sends can change it.
[`packages/core/src/trade-autosign.ts`](../packages/core/src/trade-autosign.ts),
[`packages/core/src/approvals.ts`](../packages/core/src/approvals.ts)

## What leaves your device

| What is sent | To | When |
| --- | --- | --- |
| Your EVM and Solana addresses | The site you connect to, and MAXXING's API | Connecting and signing in |
| The signatures you approve | The site that asked | Each approved request |
| An app sign-in: addresses, a nonce, a timestamp and two signatures over a readable message | MAXXING's API | Signing in to an app through the wallet window |
| Social sign-in: a one-time challenge, a nonce and the wallet page's origin to start; a one-time ticket and its verifier to finish | MAXXING's API, and the provider you chose (for example Google) in its own window | "Continue with …" in the wallet window |
| The app's id, to load its public profile, logo and sign-in options | MAXXING's API | Opening the wallet window for an app |
| The app's id and the word "connect" or "sign" (usage counts for the app's developer) | MAXXING's API | Connecting and signing |
| The unsigned transaction and your address, for a balance check and a simulated preview | MAXXING's read-only RPC relay | When the wallet window shows you a transaction |
| A request for public display settings (today, the MAXXING website address). It carries nothing about you or your wallet. | MAXXING's API | Opening the Connected apps page on a device with no wallet |

**Never sent:** the recovery phrase, any private key, the data key, the master key, the password, the passkey's PRF output, or the encrypted vault.
There is no server-side backup of your wallet. Linking a social account links your **addresses** only, and a new device restores
from your recovery phrase.

## What MAXXING cannot do

- Read, export or restore your recovery phrase or keys. MAXXING has no copy.
- Sign with your keys on its servers. The servers verify your signatures; they hold nothing that can create them.
- Freeze, move or recover the assets in your wallet. Your addresses are ordinary EVM and Solana accounts, controlled by your keys.

What your open wallet signs is decided by you and by the code running in your browser. The next section covers that code.

## What still depends on MAXXING

These are the points where you still rely on MAXXING. We list them so you can judge them for yourself.

1. **The code your browser runs.** `wallet.maxxing.ad` is a website, so your browser runs the JavaScript MAXXING serves at the
   moment you open it. Its source is `apps/wallet` in this repository. Deployments are moving to build directly from this
   repository, so that each one matches a public commit anyone can rebuild and compare. Even then, a web user trusts each deployed
   version as it loads. The MAXXING browser extension, built reproducibly from tagged public code and installed once, is meant to
   remove this trust point for the people who use it.
2. **Trades on maxxing.ad.** maxxing.ad's code (which is not in this repository) can have your open wallet sign a recognized
   MAXXING trade without asking you, within the daily limit: a MAXXING router order for your address, or a gas-free batch that
   only approves a limited amount to Relay, calls Relay and pays MAXXING's fee wallet, with its first EIP-7702 authorization (to
   the one contract in point 4 only). It can't send your money anywhere else without your approval, and with "Ask me before every
   trade" on it gets nothing without your approval. In every case the wallet never reveals your keys or phrase.
3. **Which site counts as maxxing.ad.** The home site's addresses are built into the wallet
   ([`apps/wallet/src/first-party.ts`](../apps/wallet/src/first-party.ts)), and a production build accepts `https://` addresses
   only. A build can replace the list through the `VITE_WALLET_APPS` setting. Every build publishes the list it uses at
   [`/first-party-apps.json`](https://wallet.maxxing.ad/first-party-apps.json), with `"source": "built-in"` or
   `"source": "VITE_WALLET_APPS"`, and this repository's CI fails if its build does not use the built-in list.
4. **One delegation contract.** Gasless trades on EVM networks use EIP-7702. Your account may delegate to exactly one contract,
   `0x000000009B1D0aF20D8C6d0A44e162d11F9b8f00` (Calibur, by Relay), and the wallet refuses any other
   ([`packages/core/src/signing.ts`](../packages/core/src/signing.ts)). MAXXING's code adds no key of its own to a delegated
   account; it only passes on batches of calls that you signed. The contract belongs to Relay, not MAXXING; you can review it on
   chain.
5. **The network data you see.** Balances and transaction previews come through MAXXING's read-only RPC relay. A wrong answer
   could show you a wrong preview, but it can't sign anything. What you approve is always the request itself, decoded on your
   device.
6. **Contracts are a separate matter.** Self-custody covers your wallet. Tokens, pools and fee modules launched through MAXXING are
   smart contracts with their own rules, such as owner-set fee routes, verifiers for social claims and holder rewards, and settings
   for future launches. None of those powers can take assets out of your wallet. They are documented with the contracts, and you
   can check on chain who holds each owner role.

## How to check it yourself

**Read the code.** Key creation, encryption and signing are in [`packages/core/src`](../packages/core/src). What each screen
shows, asks and sends is in [`apps/wallet/src`](../apps/wallet/src). [Architecture](ARCHITECTURE.md) gives a map.

**Run the tests.**

```bash
pnpm install --frozen-lockfile
pnpm --filter @maxxing/wallet-core test
pnpm --filter @maxxing/wallet-frame test
```

Three of them check the claims on this page directly:

- [`packages/core/tests/no-leak.test.ts`](../packages/core/tests/no-leak.test.ts) creates, opens, signs with, re-keys, restores
  and removes wallets with every network API and the console trapped. It fails if any of them is used, or if storage holds a
  secret in readable form. It also fails if any core file references the network, the console, other windows or workers.
- [`apps/wallet/tests/no-leak.test.ts`](../apps/wallet/tests/no-leak.test.ts) runs every request the wallet window can send while
  a wallet is open and records URLs, headers and bodies, text and binary. It fails if any of them carries the phrase, a key or the
  password, and it fails if a file starts using the network, other windows or workers without being reviewed.
- [`apps/wallet/tests/consent.test.ts`](../apps/wallet/tests/consent.test.ts) checks that every kind of signature that isn't a
  recognized trade is shown and approved first, that declining signs nothing, that what was approved is what was signed, that a
  recognized trade signs with no screen only within the daily limit, and that a send or an unknown signature always asks.

**Watch the network.** Open `wallet.maxxing.ad` with your browser's developer tools on the Network tab and use the wallet. Your
browser enforces the pages' Content-Security-Policy, set in [`apps/wallet/vercel.json`](../apps/wallet/vercel.json):

- the embedded frame that maxxing.ad loads may connect only to `wallet.maxxing.ad` itself (`connect-src 'self'`), which serves the
  wallet's static files;
- the wallet window may connect only to `wallet.maxxing.ad` and `api.maxxing.ad`.

**Rebuild and compare.** Every wallet release (tag `wallet-v<version>`) publishes `SHA256SUMS`, the hash of every file it builds,
with a build-provenance attestation. `wallet.maxxing.ad` serves `/build-manifest.json`, naming the release it is. One command
fetches every live file and compares it with that release; [Verify the wallet you run](VERIFY.md) has it, and the steps to rebuild
a release yourself and to check an installed extension. Also check that
`https://wallet.maxxing.ad/first-party-apps.json` says `"source": "built-in"`.

**Check the SDK.** Every `@maxxing/wallet-sdk` release on npm carries provenance that links it to the commit and workflow run that
built it. Run `npm audit signatures` in your project.

If you find anything that doesn't match this page, please tell us privately; see [SECURITY.md](../SECURITY.md).

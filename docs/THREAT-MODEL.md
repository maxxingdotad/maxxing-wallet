# Wallet threat model

What the MAXXING wallet protects you against, and what it doesn't. It covers the web wallet at `wallet.maxxing.ad`
([`apps/wallet`](../apps/wallet)), its key code ([`packages/core`](../packages/core)) and the SDK sites use to talk to it
([`packages/sdk`](../packages/sdk)). [Self-custody](SELF-CUSTODY.md) explains the mechanisms in more detail, with links to the code.

We publish this so you can judge the wallet for yourself. If you find a way around anything listed under "Protected", please report
it: see [SECURITY.md](../SECURITY.md) or [developers.maxxing.ad/security](https://developers.maxxing.ad/security).

## In short

| You are protected against | You are not protected against |
| --- | --- |
| MAXXING taking, freezing or restoring your keys | Someone who has your recovery phrase |
| A website signing something you didn't approve | Malware on your device, or a browser that is already compromised |
| A website reading your keys, phrase or password | Someone who copies your browser's storage and guesses a weak password offline |
| A leak of MAXXING's servers or database exposing your keys | Losing your phrase and your device at the same time |
| A changed SDK package on npm going unnoticed | What you approve yourself, including trades on maxxing.ad within the daily limit and app permissions you turned on |
| Someone using your browser after you sign out, without your password | A tampered `wallet.maxxing.ad` deployment, for web users (see "The code you run") |

## Keys stay on your device

Your recovery phrase and private keys are created in your browser and never leave it. They are stored encrypted, and decrypted only
in memory inside the wallet's own page while you use it. MAXXING has no copy and no way to make one.

- **Protected:** a breach of MAXXING's servers, a malicious MAXXING employee, or a court order to MAXXING cannot reveal or move your
  funds. There is nothing on the server to hand over.
- **Protected:** websites, including maxxing.ad, run in a different origin from the wallet. They can ask the wallet to sign, but they
  can't read its storage or memory.
- **Not protected:** if your device runs malware that reads the screen, the keyboard or the browser's memory, it can steal what you
  type or see. No web wallet can defend against a compromised device.

## Password and passkey

The wallet opens with a password. One password opens every wallet on the device. When you choose it, it must have at least 8
characters (at least 10 if it is only digits), and common or easy-to-guess passwords are refused. The password is never stored. It
is turned into a key with PBKDF2-SHA-256 (600,000 iterations), and that key wraps the device's master key. The master key wraps each
wallet's data key. A passkey (Face ID, Touch ID, Windows Hello or a security key, through WebAuthn PRF) can open a wallet instead.
The wallet offers one right after you create or restore a wallet. The password always works.

- **Protected:** someone who picks up your device after you sign out can't open the wallet without the password or passkey.
- **Protected:** guessing in the app is slow, because every try costs the full key derivation (600,000 rounds of PBKDF2).
- **Not protected: offline guessing of a weak password.** Someone who copies your browser's storage (for example from a stolen,
  unlocked laptop, a backup of your browser profile, or malware) can try passwords on their own computer. A wrong try doesn't make
  the next one wait, and the 600,000 rounds are the only cost per try. How long this takes depends on how strong your password is,
  so a long, unique password is what keeps it out of reach. Protect your device and browser profile too.
- **Not protected:** a passkey adds a hardware-backed way in, but the password always works, so a passkey does not remove the
  offline-guessing risk above.
- **Forgot your password:** restore with your recovery phrase.

## A new device restores from your phrase

Each device keeps its own encrypted copy. To use your wallet on a new device, you enter your recovery phrase there.

- **Protected:** there is no cloud copy of your wallet to steal, phish or subpoena. Signing in with a social account links your
  **addresses** to your profile; it never stores or restores your keys.
- **Not protected:** if you lose your recovery phrase and every device that holds the wallet, nobody can restore it, MAXXING
  included. Write the phrase down and keep it offline before you add funds.
- **By choice:** the wallet does not sync between devices. Sync would need your keys, or something that unlocks them, to travel
  between devices; restoring from the phrase keeps them on each device.

## Every signature is approved

By default, every signing request opens the wallet's approval screen. It shows who is asking, the network, the amounts, the highest
possible fee, and warnings such as unlimited token approvals. What is signed is exactly what was shown, and a request the screen
can't show faithfully is refused.

- **Protected:** a website can't sign on your behalf, change the amount after you approve, or hide what a request does behind a
  screen that shows something else.
- **Not protected:** you can still approve something harmful, such as a scam token approval. Read the screen before you approve,
  and check the website address.
- **Not protected:** previews and balances come from MAXXING's read-only RPC relay. A wrong answer there could show a wrong preview,
  but can't sign anything; the request itself is always decoded on your device.

## Trades on maxxing.ad sign with no screen, within limits

Buys, sells and launches on maxxing.ad sign straight away, with no wallet screen. The wallet itself decides what counts as a trade;
the website can't. Everything else asks: sends, withdrawals, sign-ins, unknown signatures, every other site, revealing the phrase
and exporting keys.

- **Only recognized trades:** an order for MAXXING's router contract on that chain, signed for your own address, or a gas-free
  batch that only approves a limited amount to Relay's contracts, calls Relay, and pays the network fee to MAXXING's fee wallet.
  The wallet reads these contract addresses and the daily limit from MAXXING's API itself, never from the page. If it can't read
  them, every trade asks.
- **Limited in money:** a daily limit in dollar coins (USDC, USDT, USDG) set by MAXXING, $1,000 unless MAXXING changes it. A trade
  that would pass the limit in any 24 hours, or that allows an unlimited amount, asks you as usual. Tokens you sell are not counted
  in dollars.
- **Your choice:** turn on "Ask me before every trade" in the wallet's own settings, and every trade shows the screen first.
  Nothing maxxing.ad sends can change that setting.
- **Not protected:** maxxing.ad's code can start trades within those limits without asking. If maxxing.ad itself were compromised,
  it could trade within those limits, but only through MAXXING's router and Relay, never by sending your money elsewhere.

## App permissions ("session keys") have limits

A connected app may ask once to have some of its transactions signed without a prompt. The key never leaves the wallet; the wallet
checks every request against the permission and asks as usual for anything outside it.

- **Limited:** only the networks and addresses the permission names, at most a set amount per transaction and in total (network fee
  included), optionally plain transfers of named tokens within their own amounts, and for at most 7 days. Turning it off or
  disconnecting the app ends it at once.
- **Never covered, always asked:** token approvals and allowances (including Permit2 and setApprovalForAll), typed data such as
  permits, messages, Solana, deploying new code, and any transaction whose cost can't be bounded.
- **Not protected:** within the limits you accepted, the app can spend without asking. A signature the app never sends still counts
  against the limit.

## What the server can and can't see

**MAXXING's servers can see:** your public addresses; the signatures you send to sign in, and what you sign in to; which apps you
connect to and when you sign with them (as counts for each app's developer); transactions you ask to preview, through the read-only
RPC relay; and, if you use social sign-in, which social account you linked to which addresses. Everything on a public blockchain is
public to everyone, MAXXING included.

**MAXXING's servers can't see:** your recovery phrase, private keys, password, passkey secret or encrypted vault. None of them is ever
sent. The wallet's tests fail if any request carries them.

## The code you run

`wallet.maxxing.ad` is a website, so your browser runs the code MAXXING serves each time you open it.

- **Protected:** the source is public in this repository, its CI prints the file hashes of every build, each build publishes the
  list of sites it treats as maxxing.ad, and the pages' Content-Security-Policy limits who they can talk to. You can rebuild and compare (see
  [Self-custody](SELF-CUSTODY.md#how-to-check-it-yourself)).
- **Protected:** every `@maxxing/wallet-sdk` release on npm carries provenance linking it to the public commit and workflow that
  built it. `npm audit signatures` checks it. A package changed after it was built would fail that check.
- **Not protected:** a web user trusts each deployed version as it loads. If MAXXING's hosting were compromised, a changed page could
  reach users before anyone compared the hashes.
- **Not protected:** the packages the wallet depends on (such as the cryptography libraries) are part of what you trust. They are
  pinned to exact versions by the lockfile, so a new version never arrives unnoticed.

## Outside this model

- **Phishing.** A fake site that looks like MAXXING can ask you to type your phrase. MAXXING never asks for it. On the web, the wallet
  only runs at `wallet.maxxing.ad`.
- **Other wallets.** If you connect a different wallet to maxxing.ad, that wallet's own security applies.

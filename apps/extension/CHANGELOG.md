# MAXXING Wallet browser extension: changelog

Each version is released as tag `extension-v<version>` in github.com/maxxingdotad/maxxing-wallet, with its store packages,
their SHA-256 hashes and a build-provenance attestation (docs/VERIFY.md).

## 1.2.0

- **Token approvals, from every app.** Settings → Token approvals now lists every approval still open on each network, not only
  the ones this wallet gave: grouped by risk (revoke these first), with the reason in words (no limit, a plain wallet can spend,
  an unknown app, an old approval, a flagged token). Revoke any of them in the same review as a send, on EVM networks and Solana
  (a token account's delegate). A revoke is signed only when the wallet reads it as exactly that revoke.
- **Honest about what was checked.** Each network says whether its whole history was read, only recent activity, or nothing
  right now. When no network could be checked, the screen says so with Try again instead of "No open approvals". A network still
  being checked is asked once more before the screen settles.
- **A safety check before you sign.** Transactions from sites and swaps are checked by MAXXING before you confirm: what the
  transaction lets someone spend, and the risk of the token it trades. Serious warnings need an "I understand" tick first. The
  check only adds warnings: when it's slow or unreachable, the screen works as before.
- **Profit and loss.** Home shows your total profit or loss next to your balance, each token shows its own in the list, and a
  token's page shows its cost and gains, when MAXXING has your trades.
- **Same password rules as the wallet window.** The extension uses the wallet core's password rules (6 or more digits still allowed).
- Network data refreshed from MAXXING's chain list.

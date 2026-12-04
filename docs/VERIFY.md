# Verify the wallet you run

You don't have to take our word that the MAXXING wallet is built from this repository. Each release says exactly which files the
build writes, and you can check that against what you run: the wallet window at `wallet.maxxing.ad`, or the browser extension.

- [What a release contains](#what-a-release-contains)
- [Check the live wallet](#check-the-live-wallet)
- [Rebuild a release yourself](#rebuild-a-release-yourself)
- [Check an installed extension](#check-an-installed-extension)
- [Check the attestation](#check-the-attestation)
- [If something doesn't match](#if-something-doesnt-match)

## What a release contains

Releases are tagged `wallet-v<version>` (the wallet window), `extension-v<version>` (the browser extension) and `sdk-v<version>`
(the SDK on npm). The [release workflow](../.github/workflows/release-builds.yml) builds each wallet and extension release twice,
on two fresh GitHub runners, and publishes it only if both builds are identical to the byte. Each release on the
[Releases page](https://github.com/maxxingdotad/maxxing-wallet/releases) has:

| File | What it is |
| --- | --- |
| `SHA256SUMS` | The SHA-256 of every file the build writes, in `sha256sum` format. For the extension, also each store zip, and each file as `chrome/<path>` and `firefox/<path>`. |
| `build-manifest.json` | Wallet only. What `https://wallet.maxxing.ad/build-manifest.json` says for this release: the version, the commit and the same hashes. |
| `maxxing-wallet-chrome-<version>.zip` and the others | Extension only. The Chrome, Edge and Firefox packages, and the source zip. |
| `attestation.sigstore.json` | GitHub's build-provenance attestation: a signed statement that this repository's workflow, at this commit, built each file above. |

The builds are reproducible: Node is pinned in [`.node-version`](../.node-version), pnpm in `package.json` (`packageManager`), every
dependency in `pnpm-lock.yaml`, and no build writes a timestamp. The same tag gives the same files on any machine.

## Check the live wallet

`wallet.maxxing.ad` serves a build manifest at
[`https://wallet.maxxing.ad/build-manifest.json`](https://wallet.maxxing.ad/build-manifest.json). It names the version. The check
downloads that version's `SHA256SUMS`, fetches every listed file from the live site, hashes it and compares:

```bash
git clone https://github.com/maxxingdotad/maxxing-wallet && cd maxxing-wallet
pnpm install --frozen-lockfile
pnpm --filter @maxxing/wallet-frame verify:live
```

It ends with `MATCH` or `DIFFERENT`, and names every file that differs. `_headers` (Cloudflare's header rules) is in `SHA256SUMS` but
is never served, so it is skipped. The [Verify live wallet](../.github/workflows/verify-live.yml) workflow runs the same check every
hour, in public. [developers.maxxing.ad/verify](https://developers.maxxing.ad/verify) shows MAXXING's own latest result.

Without installing anything, you can check any single file by hand:

```bash
curl -sL https://wallet.maxxing.ad/build-manifest.json            # the version and every file's hash
curl -sL https://github.com/maxxingdotad/maxxing-wallet/releases/download/wallet-v<version>/SHA256SUMS
curl -sL https://wallet.maxxing.ad/assets/<file> | sha256sum      # must equal the line for assets/<file>
```

## Rebuild a release yourself

You need Git, Node at the version in `.node-version`, and pnpm 10 (`corepack enable` installs the one `package.json` names).

**The wallet window:**

```bash
git clone https://github.com/maxxingdotad/maxxing-wallet && cd maxxing-wallet
git checkout wallet-v<version>
corepack enable
pnpm install --frozen-lockfile
VERCEL_ENV=production pnpm --filter @maxxing/wallet-frame build   # with no VITE_* variables set
curl -sLo SHA256SUMS https://github.com/maxxingdotad/maxxing-wallet/releases/download/wallet-v<version>/SHA256SUMS
pnpm --filter @maxxing/wallet-frame exec tsx scripts/verify-build.ts check dist ../../SHA256SUMS
```

The last step ends with `MATCH`. `cd apps/wallet/dist && sha256sum -c ../../../SHA256SUMS` checks the same with standard tools.
Remove any `.env` file in the checkout first: Vite reads `VITE_*` values from it, and they change the files.

**The extension:**

```bash
git checkout extension-v<version>
pnpm install --frozen-lockfile
pnpm --filter @maxxing/extension build
node apps/extension/scripts/package.mjs
pnpm --filter @maxxing/extension exec tsx scripts/release-sums.ts
curl -sLo release-SHA256SUMS https://github.com/maxxingdotad/maxxing-wallet/releases/download/extension-v<version>/SHA256SUMS
diff apps/extension/store/out/SHA256SUMS release-SHA256SUMS && echo MATCH
```

## Check an installed extension

Every file of the extension you run must be the release's, byte for byte. A browser's signature (a `_metadata/` folder, and
`update_url` in `manifest.json`) is the only difference the check allows.

1. Find the version you have: open `chrome://extensions` and read the MAXXING Wallet card (turn on Developer mode to see its ID).
2. Find your installed copy: on Windows `%LOCALAPPDATA%\Google\Chrome\User Data\Default\Extensions\<ID>\<version>_0`, on macOS
   `~/Library/Application Support/Google/Chrome/Default/Extensions/<ID>/<version>_0`, on Linux
   `~/.config/google-chrome/Default/Extensions/<ID>/<version>_0`. A `.crx` package works too.
3. Download that version's `SHA256SUMS` from the release `extension-v<version>`, then compare:

   ```bash
   pnpm --filter @maxxing/extension exec tsx scripts/release-sums.ts verify <path to the folder or .crx> <path to SHA256SUMS>
   ```

It ends with `MATCH: all N files are the release's chrome build.` Edge uses the same Chrome package. For Firefox, pass the `.xpi`
with `--browser firefox`; Firefox's signature folder (`META-INF/`) is left out the same way.

## Check the attestation

Every file in a release, and every file of the build it lists, is covered by a build-provenance attestation. With the
[GitHub CLI](https://cli.github.com):

```bash
gh attestation verify SHA256SUMS --repo maxxingdotad/maxxing-wallet
curl -sLo file.js https://wallet.maxxing.ad/assets/<file> && gh attestation verify file.js --repo maxxingdotad/maxxing-wallet
```

A passing check shows the workflow (`release-builds.yml`), the tag and the commit that produced the file.

## If something doesn't match

First rebuild from a clean checkout with the pinned Node and no `.env` file. If a file from the live site or an installed extension still
differs from its release, please tell us privately, as described in [SECURITY.md](../SECURITY.md).

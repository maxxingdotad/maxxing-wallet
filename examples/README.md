# Starters

Small apps that run as they are, each on [`@maxxing/wallet-sdk`](../packages/sdk/README.md) from npm. Copy a folder out of this
repository, install it with npm and start it.

| Starter | What it shows |
| --- | --- |
| [`react`](react) | Vite + React: sign-in with `<ConnectButton />`, balances, signing, sending, trending tokens with live prices and the trade widget, all from `@maxxing/wallet-sdk/react`. |
| [`nextjs`](nextjs) | Next.js App Router: the wallet in client components, the MAXXING Data API in a route handler with your secret, and sign-in checked on the server (`verifySignIn`, `verifyIdentityToken`). |
| [`expo`](expo) | Expo (React Native): networks, trending tokens, live prices and hourly charts from the MAXXING Data API, read through your own server so the app never holds your secret. Wallet sign-in isn't part of it (see its README). |
| [`node`](node) | Node 18+: the MAXXING Data API and live stream with your secret, webhook signatures checked with `verifyWebhook`, and Sign-In with Ethereum and identity tokens checked on the server. |

## Before you start

1. Create an app at [developers.maxxing.ad](https://developers.maxxing.ad) and add your site's address to its websites
   (each starter's README says which one). Server starters also need a secret from the app's **Keys** tab.
2. New apps work on localhost right away. To use your https site, verify it in the dashboard (a DNS TXT record or a file at
   `/.well-known/maxxing.txt`); it goes live at once.
3. In the starter's folder, copy `.env.example` to the file its README names and fill in your values. Never commit that file.

The app id (`app_…`) is public and safe in a web page. The secret (`mxsk_…`) is for servers only.

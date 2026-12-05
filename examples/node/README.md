# MAXXING Node starter

Server-side use of `@maxxing/wallet-sdk` on Node 18 or newer, in TypeScript (run with `tsx`, no build step):

| Command | File | What it shows |
| --- | --- | --- |
| `npm run data` | [`src/data.ts`](src/data.ts) | The MAXXING Data API with your secret: networks, trending tokens, prices and hourly candles. |
| `npm run stream` | [`src/stream.ts`](src/stream.ts) | The live stream: price moves and new-trade signals for the top tokens, over one connection that reconnects by itself. |
| `npm run server` | [`src/server.ts`](src/server.ts) | An HTTP server on port 3001: webhooks checked with `verifyWebhook`, Sign-In with Ethereum with `createSignIn` and `verifySignIn`, identity tokens from `signIn()` checked with `verifyIdentityToken`, and read-only Data API calls for your own mobile app. |
| `npm run webhook:test` | [`src/send-test-webhook.ts`](src/send-test-webhook.ts) | Sends a signed test event to the running server, the way MAXXING does. |

## Run it

1. Create an app at [developers.maxxing.ad](https://developers.maxxing.ad) and add your site (for example `http://localhost:3000`)
   to its websites. Create a server secret on the app's **Keys** tab and, for webhooks, an endpoint on the **Webhooks** tab.
   New apps work on localhost right away. To use your https site, verify it in the dashboard (a DNS TXT record or a file at
   `/.well-known/maxxing.txt`); it goes live at once.
2. Copy `.env.example` to `.env` and fill in `MAXXING_SECRET_KEY`, `MAXXING_APP_ID`, `MAXXING_WEBHOOK_SECRET` and `SITE_URL`.
3. Install and run:

```sh
npm install
npm run data
npm run stream
npm run server
npm run webhook:test   # in a second terminal, while the server runs
```

## The server's routes

| Route | Body | Answer |
| --- | --- | --- |
| `POST /webhooks/maxxing` | A MAXXING webhook call, as sent | `200`, or `400` with `MISSING_HEADERS`, `TIMESTAMP_TOO_OLD`, `BAD_SIGNATURE`, … |
| `POST /auth/nonce` | `{ address, chainId }` | `{ nonce, message }`: have the user sign `message` in the wallet (`personal_sign`) |
| `POST /auth/verify` | `{ nonce, signature }` | `{ address }`, or `401` with `WRONG_DOMAIN`, `EXPIRED`, `BAD_SIGNATURE`, … |
| `POST /auth/identity` | `{ token }` | `{ id, wallet, accounts }` for the person who signed in |
| `GET /v1/public/…` | — | The MAXXING Data API's answer for chains, search, prices, tokens, candles, trades and holders |

- **Webhooks** need a public `https://` address: deploy the server, or forward a public tunnel to port 3001 while you develop,
  and add `https://<your host>/webhooks/maxxing` in the dashboard.
- **Sign-in nonces and webhook ids** are kept in memory so the starter runs without setup. Use your database in production.
- **The read-only Data API route** lets a mobile app (see the Expo starter) read data without holding your secret. Anyone who can
  reach it uses your quota, so put it behind your own sign-in or rate limit before you deploy it.

The full SDK guide is in [`packages/sdk/README.md`](https://github.com/maxxingdotad/maxxing-wallet/blob/main/packages/sdk/README.md).

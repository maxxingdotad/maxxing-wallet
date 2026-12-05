# MAXXING Next.js starter

A Next.js (App Router) app with the MAXXING wallet in the browser and the MAXXING Data API and sign-in checks on the server:

- **Browser** ([`app/providers.tsx`](app/providers.tsx), [`app/wallet-panel.tsx`](app/wallet-panel.tsx)): `<MaxxingProvider>`,
  `<ConnectButton signIn />`, `useMaxxing()` and `useSignMessage()` from `@maxxing/wallet-sdk/react`, and live prices with
  `usePrices()` ([`app/markets.tsx`](app/markets.tsx)).
- **Data API on the server** ([`app/api/markets/route.ts`](app/api/markets/route.ts)): networks and trending tokens, read with your
  app's secret (`MAXXING_SECRET_KEY`, sent as `Authorization: Bearer mxsk_…`). The secret never reaches the browser.
- **Sign-in checked on the server** with `@maxxing/wallet-sdk/server`:
  - [`app/api/auth/nonce/route.ts`](app/api/auth/nonce/route.ts) writes a one-time Sign-In with Ethereum message (`createSignIn`),
  - [`app/api/auth/verify/route.ts`](app/api/auth/verify/route.ts) checks the signature against the stored message (`verifySignIn`),
  - [`app/api/auth/identity/route.ts`](app/api/auth/identity/route.ts) checks the identity token from `signIn()`
    (`verifyIdentityToken`).

## Run it

1. Create an app at [developers.maxxing.ad](https://developers.maxxing.ad) and add `http://localhost:3000` to its websites. Create
   a server secret on the app's **Keys** tab.
   New apps work on localhost right away. To use your https site, verify it in the dashboard (a DNS TXT record or a file at
   `/.well-known/maxxing.txt`); it goes live at once.
2. Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_MAXXING_APP_ID`, `MAXXING_SECRET_KEY` and, once deployed, `SITE_URL`.
3. Install and start:

```sh
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). `npm run build` builds for production; `npm start` serves the build.

## Before you ship

- **Store sign-in nonces in your database.** [`lib/server.ts`](lib/server.ts) keeps them in memory so the starter runs without
  setup; that doesn't survive a restart or work across several servers.
- **Start a session** where [`app/api/auth/verify/route.ts`](app/api/auth/verify/route.ts) says so, with the cookie or auth library
  you already use.
- **Set `SITE_URL`** to your https address. Sign-in messages name its host, and the server accepts only those.

The full SDK guide is in [`packages/sdk/README.md`](https://github.com/maxxingdotad/maxxing-wallet/blob/main/packages/sdk/README.md).

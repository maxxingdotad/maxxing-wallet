# MAXXING Expo starter

An Expo (React Native) app on the MAXXING Data API, with `@maxxing/wallet-sdk/data`:

- the networks the MAXXING Data API covers (`data.chains()`), as filter chips,
- trending tokens on every network or one (`data.tokens()`),
- live prices for the listed tokens (`data.watchPrices()`),
- the picked token's last day in hourly candles (`data.candles()`), drawn as bars.

## What it covers

This starter is market data only. Connecting a MAXXING wallet, signing in and signing run in the MAXXING wallet window, which
the SDK opens as a browser window on `wallet.maxxing.ad`. React Native has no such window, so `createMaxxingWallet`,
`<MaxxingProvider>`, `<ConnectButton>` and the wallet hooks aren't used here. For wallet sign-in, use the React or Next.js
starter in a browser.

**Where the data comes from.** A native app has no website address, so the MAXXING Data API doesn't accept your public app id
from a phone, and your secret must never ship inside an app. On a phone the app reads through your own server, which adds the
secret: the [Node starter](../node)'s `npm run server` does exactly this at `/v1/public/…`. Prices then refresh every 15 seconds.
In a browser (Expo web), the app can read straight from MAXXING with your app id, with prices from the live stream.

## Run it

1. Create an app at [developers.maxxing.ad](https://developers.maxxing.ad). For Expo web, add `http://localhost:8082` to its
   websites. New apps work on localhost right away. To use your https site, verify it in the dashboard (a DNS TXT record or a
   file at `/.well-known/maxxing.txt`); it goes live at once.
2. For a phone, start the [Node starter](../node)'s server (`npm run server`, port 3001) with your secret in its `.env`.
3. Copy `.env.example` to `.env`. Set `EXPO_PUBLIC_MAXXING_API_URL` to that server as your phone reaches it (your computer's
   network address, for example `http://192.168.1.10:3001`). For Expo web only, you can instead leave it empty and set
   `EXPO_PUBLIC_MAXXING_APP_ID`.
4. Install and start:

```sh
npm install
npm start          # scan the QR code with Expo Go, or press a / i for an emulator
npm run web        # in a browser at http://localhost:8082
```

Everything lives in [`App.tsx`](App.tsx); [`src/maxxing.ts`](src/maxxing.ts) sets up the Data API client. The full SDK guide is in
[`packages/sdk/README.md`](https://github.com/maxxingdotad/maxxing-wallet/blob/main/packages/sdk/README.md).

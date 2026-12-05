# MAXXING React starter

A Vite + React app with the MAXXING wallet and the MAXXING Data API working together, all through
`@maxxing/wallet-sdk/react`:

- sign in with a social account or a MAXXING wallet (`<ConnectButton signIn />`, `useMaxxing()`),
- the network and balance, including any ERC-20 (`useBalance`),
- signing a message (`useSignMessage`),
- sending a transaction and following it to confirmation (`useSendTransaction`, `useTransactionReceipt`),
- trending tokens with live prices (`useMaxxingQuery`, `usePrices`) and the trade widget (`<TradeWidget />`).

## Run it

1. Create an app at [developers.maxxing.ad](https://developers.maxxing.ad) and add `http://localhost:3000` to its websites.
   New apps work on localhost right away. To use your https site, verify it in the dashboard (a DNS TXT record or a file at
   `/.well-known/maxxing.txt`); it goes live at once.
2. Copy `.env.example` to `.env` and set `VITE_MAXXING_APP_ID` to your app id (`app_…`). The app id is public, not a secret.
3. Install and start:

```sh
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). `npm run build` type-checks and builds the site into `dist/`.

## Where things are

- [`src/main.tsx`](src/main.tsx) wraps the app in `<MaxxingProvider>`.
- [`src/App.tsx`](src/App.tsx) has every card: account, sign, send and markets.
- [`src/styles.css`](src/styles.css) is the look; change it freely.

Networks come from the wallet (`useMaxxing().networks`) and tokens from the MAXXING Data API, so nothing here is tied to one
chain. The full SDK guide is in [`packages/sdk/README.md`](https://github.com/maxxingdotad/maxxing-wallet/blob/main/packages/sdk/README.md).

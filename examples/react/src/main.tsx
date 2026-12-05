import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MaxxingProvider } from "@maxxing/wallet-sdk/react";
import { App } from "./App";
import "./styles.css";

// Your app id from developers.maxxing.ad. It is public, not a secret. `?app=app_…` in the address overrides the .env value.
const appId = new URLSearchParams(location.search).get("app") || import.meta.env.VITE_MAXXING_APP_ID || "";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {appId ? (
      <MaxxingProvider appId={appId} appearance={{ theme: "dark", accent: "#8B5CF6" }}>
        <App />
      </MaxxingProvider>
    ) : (
      <main className="page"><section className="card empty"><h1>Add your app id</h1><p>Copy <code>.env.example</code> to <code>.env</code> and set <code>VITE_MAXXING_APP_ID</code>, or open this page with <code>?app=app_…</code>.</p></section></main>
    )}
  </StrictMode>,
);

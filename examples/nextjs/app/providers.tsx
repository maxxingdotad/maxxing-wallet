"use client";
import type { ReactNode } from "react";
import { MaxxingProvider } from "@maxxing/wallet-sdk/react";

export function Providers({ children }: { children: ReactNode }) {
  const appId = process.env.NEXT_PUBLIC_MAXXING_APP_ID;
  if (!appId) {
    return (
      <main className="page">
        <section className="card"><h1>Add your app id</h1><p className="muted">Copy <code>.env.example</code> to <code>.env.local</code>, set <code>NEXT_PUBLIC_MAXXING_APP_ID</code> and restart <code>npm run dev</code>.</p></section>
      </main>
    );
  }
  return <MaxxingProvider appId={appId} appearance={{ theme: "dark", accent: "#8B5CF6" }}>{children}</MaxxingProvider>;
}

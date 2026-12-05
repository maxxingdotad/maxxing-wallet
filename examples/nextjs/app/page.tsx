import { ConnectButton } from "@maxxing/wallet-sdk/react";
import { Markets } from "./markets";
import { WalletPanel } from "./wallet-panel";

export default function Home() {
  return (
    <div className="page">
      <header className="top">
        <div className="brand"><span className="logo" />Your app</div>
        <ConnectButton signIn showBalance />
      </header>
      <main className="grid">
        <WalletPanel />
        <Markets />
      </main>
      <footer className="foot">Built with <code>@maxxing/wallet-sdk</code> and Next.js</footer>
    </div>
  );
}

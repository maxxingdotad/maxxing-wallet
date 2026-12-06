import { mainnetSolanaChains, networksFor } from "./networks";
import { ConnectionStore } from "./connection";
import { MaxxingEthereumProvider, announceProvider } from "./ethereum";
import { MaxxingSolanaWallet, registerWallet } from "./solana";
import { WalletWindow } from "./transport";
import type { GrantedPermission, MaxxingUser, PermissionRequest, WalletConnection } from "./protocol";
import type { WalletTheme } from "./theme";
import { mountConnectButton, type ConnectButton, type ConnectButtonOptions } from "./widget";
import type { WindowAppearanceInput } from "./appearance";
import { mountTradeWidget, type TradeWidget, type TradeWidgetOptions } from "./trade-widget";
import { createMaxxingData, type MaxxingData } from "./data";

export { MaxxingEthereumProvider, announceProvider, PROVIDER_INFO, type EvmNetwork } from "./ethereum";
export { MaxxingSolanaWallet, registerWallet } from "./solana";
export { WalletWindow } from "./transport";
export { ProviderRpcError, ERROR_CODES, type WalletConnection, type MaxxingUser, type LinkedAccount, type PermissionRequest, type GrantedPermission } from "./protocol";
export { WALLET_ERROR_REASONS, errorReason, type WalletErrorReason } from "./errors";
export { WALLET_ICON } from "./dialog";
export { THEMES, resolveTheme, shortAddress, systemPrefersLight, type WalletTheme, type ResolvedTheme } from "./theme";
export { mountConnectButton, type ConnectButton, type ConnectButtonOptions, type ConnectMenuItem, type WidgetWallet } from "./widget";
export { defineConnectElement } from "./element";
export { mountTradeWidget, type TradeWidget, type TradeWidgetOptions } from "./trade-widget";
export { createMaxxingData, MaxxingDataError, formatUsd, parseTokenId, tokenId, type MaxxingData, type MaxxingDataOptions, type TokenSummary, type TokenDetail, type Price, type Candle, type Trade, type Holder, type Position, type WalletStats, type TokenRef, type WalletBalance, type WalletBalances, type TradeQuote, type TradeQuoteInput, type TokenStats, type TokenStatsWindow, type TokenPair, type TokenTrader, type TokenSecurity, type WalletLabel, type PnlPosition, type PnlSummary, type WalletPortfolio, type WalletPnl, type TokenWalletPnl } from "./data";
export type { BalanceChangeEvent } from "./stream";
export { createBalanceWatcher, evmBalanceProbe, solanaBalanceProbe, documentVisibility, followLiveSignal, liveBalanceSettings, DEFAULT_LIVE_BALANCES, type BalanceWatcher, type BalanceChange, type BalanceChangeReason, type BalanceProbe, type BalanceTarget, type LiveBalanceSettings, type LiveSignal, type Visibility, type RpcCall } from "./live-balances";
export { DEFAULT_APPEARANCE, cleanAppearance, type WindowAppearance, type WindowAppearanceInput } from "./appearance";
export { formatUnits, parseUnits, readBalance, readReceipt, waitForReceipt, signMessage, signTypedData, sendTransaction, switchChain, networkFor, type Balance, type Receipt, type TransactionRequest } from "./actions";

export type MaxxingWalletOptions = {
  /** Your app's id from developers.maxxing.ad. */
  appId: string;
  /** The wallet's site. Leave out for https://wallet.maxxing.ad. */
  walletUrl?: string;
  /** EVM networks your app uses (chain ids). Defaults to every mainnet MAXXING supports; a test network only when you list it. */
  chains?: number[];
  /** The network to start on. Defaults to the first of `chains`. */
  defaultChainId?: number;
  /** Your own RPC endpoints per chain id, tried before the public ones. */
  rpcUrls?: Record<number, string[]>;
  /** Solana networks to offer (Wallet Standard ids). Defaults to every Solana network MAXXING supports. */
  solanaChains?: string[];
  /** Announce the wallet to EIP-6963 and Wallet Standard apps. On by default. */
  announce?: boolean;
  /** Show the small "continue in the wallet" dialog on your page while the wallet window is open. On by default. */
  dialog?: boolean;
  /** Colours, radius and font for the connect button and the waiting dialog, so they match your site. */
  theme?: WalletTheme;
  /**
   * How the wallet window's sign-in looks on this site: theme, accent, corners, font, logo, title, welcome text, button
   * order, the MAXXING wallet option and your terms links. Fields you leave out use what you set at developers.maxxing.ad.
   */
  appearance?: WindowAppearanceInput;
  /** The Data API's address, for the trade widget. Leave out for https://api.maxxing.ad. */
  apiUrl?: string;
  /**
   * Pay your users' gas from your app's prepaid balance (developers.maxxing.ad → Gas). With this on, `eth_sendTransaction` contract
   * calls that send no coin are tried gas-free first, within your caps; when your balance or a cap runs out, or the call isn't
   * covered, the user signs an ordinary transaction and pays the gas, as without it. Off by default.
   */
  sponsorGas?: boolean;
};

export type MaxxingWallet = {
  /** EIP-1193 provider: use with viem, wagmi, ethers or directly. */
  ethereum: MaxxingEthereumProvider;
  /** Solana Wallet Standard wallet. */
  solana: MaxxingSolanaWallet;
  /** Opens the wallet to connect (once per user), and returns their addresses. */
  connect(): Promise<WalletConnection>;
  /**
   * Signs the person in: social sign-in (the methods you turned on at developers.maxxing.ad) or their MAXXING wallet.
   * Returns their addresses, who they are for your app, and an identity token to check on your server with
   * verifyIdentityToken from "@maxxing/wallet-sdk/server". From a click.
   */
  signIn(): Promise<{ connection: WalletConnection; user: MaxxingUser | null; identityToken: string | null }>;
  /** The signed-in user (id, wallet, verified social accounts), or null. */
  readonly user: MaxxingUser | null;
  /** The latest identity token for your server, or null. It lasts an hour; call signIn() again for a new one. */
  readonly identityToken: string | null;
  /**
   * Opens the person's wallet over your page: what they hold on every network, and their addresses to receive (with a QR code).
   * Connects first if needed. Resolves when they close it. From a click.
   */
  openWallet(options?: { view?: "holdings" | "receive" | "buy" }): Promise<void>;
  /**
   * Opens the wallet on Buy: crypto with a card or bank at a provider's own checkout (Transak, MoonPay or Coinbase), sent to the
   * person's wallet. The provider checks identity and takes the payment; neither you nor MAXXING see it. Shows Receive instead when
   * buying isn't offered (switched off by MAXXING, or by you on your app's Buy tab at developers.maxxing.ad). From a click.
   */
  openBuy(): Promise<void>;
  /**
   * Lets the signed-in person add a browser wallet (MetaMask, Rabby, Coinbase Wallet…) to their account in your app: one
   * signature from it, and signing in with that wallet later opens the same account. Returns the updated user and a fresh
   * identity token. Connects first if needed. From a click.
   */
  linkWallet(): Promise<{ user: MaxxingUser; identityToken: string }>;
  /**
   * Asks the person to let your app's EVM transactions be signed without a prompt, within limits: networks with a coin cap per
   * transaction and in total (fees included), the contracts you call, optional token-transfer caps, for up to 7 days. The wallet
   * window shows every limit; the key never leaves their device and the wallet checks each transaction itself. Approvals, permits,
   * messages, Solana and anything over a limit still ask. Asking again replaces the old permission. Connects first if needed.
   * From a click.
   */
  requestPermissions(request: PermissionRequest): Promise<GrantedPermission>;
  /** Ends your app's permission at once (the person can also end it on their Connected apps page). */
  revokePermissions(): Promise<void>;
  /** Forgets the connection on this site. The user can also remove your app from their wallet. */
  disconnect(): void;
  /** The connected addresses, or null. */
  readonly connection: WalletConnection | null;
  /** Called whenever the connection changes. Returns a function that stops listening. */
  onChange(listener: (connection: WalletConnection | null) => void): () => void;
  /** Puts a themed connect button (an account menu once connected) into `target`, an element or a CSS selector. */
  mountConnectButton(target: Element | string, options?: ConnectButtonOptions): ConnectButton;
  /** Puts a trade card for one token (price, chart, buy and sell) into `target`. Your app earns inside the trades it brings. */
  mountTradeWidget(target: Element | string, options: TradeWidgetOptions): TradeWidget;
  destroy(): void;
};

export { networksFor, browserRpcOrigins, browserRpcUrls, mainnetSolanaChains } from "./networks";
/** The networks the SDK knows, with their public RPC endpoints (generated from the MAXXING chain registry). */
export { SDK_CHAINS, type SdkChain } from "./chains.generated";
/** Where a site remembers the connected wallet's public addresses; wallets built on these providers can supply their own. */
export { ConnectionStore } from "./connection";

/** Sets up the MAXXING wallet for your site. Call once, early (before your wallet library looks for wallets). */
export function createMaxxingWallet(options: MaxxingWalletOptions): MaxxingWallet {
  if (!options?.appId || typeof options.appId !== "string") throw new Error("MAXXING_WALLET_APP_ID_REQUIRED");
  const walletUrl = options.walletUrl ?? "https://wallet.maxxing.ad";
  const transport = new WalletWindow({ appId: options.appId, walletUrl, dialog: options.dialog, theme: options.theme, appearance: options.appearance });
  const store = new ConnectionStore(options.appId);
  const networks = networksFor(options);
  const ethereum = new MaxxingEthereumProvider(transport, store, networks, options.defaultChainId ?? networks[0]!.chainId);
  ethereum.sponsorGas = options.sponsorGas === true;
  const solanaChains = options.solanaChains ?? mainnetSolanaChains;
  const solana = new MaxxingSolanaWallet(transport, store, solanaChains);
  if (options.announce !== false && typeof window !== "undefined") {
    announceProvider(ethereum);
    registerWallet(solana);
  }
  let data: MaxxingData | undefined;
  const wallet: MaxxingWallet = {
    ethereum, solana,
    connect: () => ethereum.connect(),
    disconnect: () => ethereum.disconnect(),
    signIn: () => ethereum.signIn(true),
    openWallet: async openOptions => {
      const connection = store.connection ?? await ethereum.connect();
      await transport.request<null>("wallet.open", { address: connection.evm, ...(openOptions?.view ? { view: openOptions.view } : {}) });
    },
    openBuy: () => wallet.openWallet({ view: "buy" }),
    linkWallet: () => ethereum.linkWallet(),
    requestPermissions: async request => {
      const connection = store.connection ?? await ethereum.connect();
      return await transport.request<GrantedPermission>("permissions.request", { ...request, address: connection.evm });
    },
    revokePermissions: async () => { await transport.request<null>("permissions.revoke"); },
    get user() { return ethereum.session?.user ?? null; },
    get identityToken() { return ethereum.session?.identityToken ?? null; },
    get connection() { return store.connection; },
    onChange: listener => { const stop = store.subscribe(listener); return () => { stop(); }; },
    mountConnectButton: (target, buttonOptions) => mountConnectButton(wallet, target, buttonOptions, options.theme),
    mountTradeWidget: (target, tradeOptions) => mountTradeWidget(wallet, data ??= createMaxxingData({ appId: options.appId, baseUrl: options.apiUrl }), target, tradeOptions, options.theme),
    destroy: () => transport.destroy(),
  };
  return wallet;
}

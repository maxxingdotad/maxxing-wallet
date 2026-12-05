import { Platform } from "react-native";
import { createMaxxingData } from "@maxxing/wallet-sdk/data";

/**
 * Where the MAXXING Data API is read from.
 *
 * - On a phone, through your own server (EXPO_PUBLIC_MAXXING_API_URL, for example the Node starter's `npm run server`). It adds
 *   your secret on the server, so the app never holds it. A native app has no website address, so the public app id alone isn't
 *   accepted there.
 * - In a browser (Expo web on a website your app lists, like http://localhost:8082), straight from MAXXING with your public app id.
 */
export const apiUrl = process.env.EXPO_PUBLIC_MAXXING_API_URL || "";
const appId = process.env.EXPO_PUBLIC_MAXXING_APP_ID || "";

/** What's missing before data can load, or null when the app is set up. */
export const setupProblem: string | null =
  Platform.OS !== "web" && !apiUrl ? "Set EXPO_PUBLIC_MAXXING_API_URL in .env to your server (for example the Node starter), then restart Expo."
  : !apiUrl && !appId ? "Set EXPO_PUBLIC_MAXXING_APP_ID (or EXPO_PUBLIC_MAXXING_API_URL) in .env, then restart Expo."
  : null;

// Through your server, the app id header is ignored; it is only a name the client needs.
export const data = createMaxxingData({ appId: appId || "app_through_server", baseUrl: apiUrl || undefined });

/** Live prices: the live stream in a browser with the app id; through your server, a check every 15 seconds. */
export const pollPrices = Boolean(apiUrl);

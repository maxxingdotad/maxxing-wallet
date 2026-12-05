// Server-only helpers. Import this file from route handlers and server components, never from a "use client" file.
import { createMaxxingData } from "@maxxing/wallet-sdk/data";

/** The MAXXING Data API with your app's secret: every call sends `Authorization: Bearer mxsk_…`. */
export function maxxingData() {
  const secret = process.env.MAXXING_SECRET_KEY;
  if (!secret) throw new Error("Set MAXXING_SECRET_KEY in .env.local (developers.maxxing.ad → your app → Keys).");
  return createMaxxingData({ secret });
}

/** This site, as sign-in messages name it: `domain` is the host (with port), `uri` the full address. */
export function site() {
  const url = new URL(process.env.SITE_URL || "http://localhost:3000");
  return { domain: url.host, uri: url.origin };
}

/**
 * Sign-in messages waiting for a signature, by nonce. Each one is used once and expires with its message.
 * Kept in memory so the starter runs without setup; use your database (or another shared store) in production.
 */
type Pending = { message: string; expiresAt: number };
const store = globalThis as typeof globalThis & { __maxxingSignIns?: Map<string, Pending> };
export const pendingSignIns = (store.__maxxingSignIns ??= new Map<string, Pending>());

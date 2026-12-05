import { createSignIn, SignInError } from "@maxxing/wallet-sdk/server";
import { pendingSignIns, site } from "@/lib/server";

// POST /api/auth/nonce { address, chainId }: writes a one-time Sign-In with Ethereum message (EIP-4361) for this site.
// The browser has the user sign it in the wallet window, then sends the signature to /api/auth/verify.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { address?: unknown; chainId?: unknown } | null;
  if (typeof body?.address !== "string" || typeof body.chainId !== "number") return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  try {
    const { domain, uri } = site();
    const { message, nonce, expiresAt } = createSignIn({ domain, uri, address: body.address, chainId: body.chainId, statement: "Sign in to the MAXXING Next.js starter." });
    // Drop expired messages, then keep this one until it is used.
    const now = Date.now();
    for (const [key, entry] of pendingSignIns) if (entry.expiresAt < now) pendingSignIns.delete(key);
    pendingSignIns.set(nonce, { message, expiresAt: Date.parse(expiresAt) });
    return Response.json({ nonce, message });
  } catch (error) {
    if (error instanceof SignInError) return Response.json({ error: error.code }, { status: 400 });
    throw error;
  }
}

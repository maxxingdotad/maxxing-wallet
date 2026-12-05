import { SignInError, verifySignIn } from "@maxxing/wallet-sdk/server";
import { pendingSignIns, site } from "@/lib/server";

// POST /api/auth/verify { nonce, signature }: checks the signature against the message this server stored for that nonce.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { nonce?: unknown; signature?: unknown } | null;
  if (typeof body?.nonce !== "string" || typeof body.signature !== "string") return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  const pending = pendingSignIns.get(body.nonce);
  pendingSignIns.delete(body.nonce); // each nonce works once
  if (!pending) return Response.json({ error: "UNKNOWN_NONCE" }, { status: 400 });
  try {
    // Always the stored message, never one the browser sends back.
    const { address, chainId } = verifySignIn({ message: pending.message, signature: body.signature, domain: site().domain, nonce: body.nonce });
    // The address is proven. Start your own session for it here (a cookie, a JWT, your auth library).
    return Response.json({ address, chainId });
  } catch (error) {
    if (error instanceof SignInError) return Response.json({ error: error.code }, { status: 401 }); // WRONG_DOMAIN, EXPIRED, BAD_SIGNATURE, …
    throw error;
  }
}

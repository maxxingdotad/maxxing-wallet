import { SignInError, verifyIdentityToken } from "@maxxing/wallet-sdk/server";

// POST /api/auth/identity { token }: checks the identity token from signIn() (an Ed25519 JWT signed by MAXXING for your app)
// and returns who signed in.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null) as { token?: unknown } | null;
  const appId = process.env.NEXT_PUBLIC_MAXXING_APP_ID;
  if (typeof body?.token !== "string" || !appId) return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  try {
    const user = await verifyIdentityToken(body.token, { appId });
    return Response.json({ id: user.sub, wallet: user.wallet, accounts: user.accounts.map(a => ({ provider: a.provider, username: a.username })) });
  } catch (error) {
    if (error instanceof SignInError) return Response.json({ error: error.code }, { status: 401 });
    throw error;
  }
}

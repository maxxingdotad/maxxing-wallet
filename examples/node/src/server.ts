// npm run server: a small HTTP server (node:http, no framework) with
//   POST /webhooks/maxxing   MAXXING webhooks, signature checked with verifyWebhook
//   POST /auth/nonce         a one-time Sign-In with Ethereum message for your site (createSignIn)
//   POST /auth/verify        the signed message checked (verifySignIn)
//   POST /auth/identity      an identity token from signIn() checked (verifyIdentityToken)
//   GET  /v1/public/…        read-only Data API calls for your own mobile app, sent on with your secret
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createSignIn, SignInError, verifyIdentityToken, verifySignIn, verifyWebhook, WebhookVerificationError } from "@maxxing/wallet-sdk/server";
import { env } from "./env.js";

const PORT = Number(process.env.PORT || 3001);
const site = new URL(process.env.SITE_URL || "http://localhost:3000");
const DOMAIN = site.host, URI = site.origin;

/** Sign-in messages waiting for a signature, by nonce. In memory for the starter: use your database in production. */
const pending = new Map<string, { message: string; expiresAt: number }>();
/** Webhook ids already handled. The same event can arrive more than once; its id stays the same. Use your database in production. */
const seen = new Set<string>();

const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 1_000_000) { reject(new Error("TOO_LARGE")); req.destroy(); } else chunks.push(chunk); });
  req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  req.on("error", reject);
});
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};
const parse = (text: string): Record<string, unknown> | null => { try { const value = JSON.parse(text); return value && typeof value === "object" ? value : null; } catch { return null; } };

async function webhook(req: IncomingMessage, res: ServerResponse) {
  // The body exactly as it arrived: a parsed and re-written body won't match the signature.
  const body = await readBody(req);
  try {
    const event = verifyWebhook(env("MAXXING_WEBHOOK_SECRET"), req.headers, body);
    if (seen.has(event.id)) return json(res, 200, { ok: true, repeat: true });
    seen.add(event.id);
    if (event.type === "trade.created") console.log(`trade: ${event.data.side} ${event.data.amountUsd ?? "?"} USD of ${event.data.token}`);
    else if (event.type === "user.signed_in") console.log(`sign-in: ${event.data.user} (${event.data.wallet.evm})`);
    else console.log(`webhook test: ${event.data.message}`);
    json(res, 200, { ok: true }); // answer 2xx within 10 seconds; do slow work after answering
  } catch (error) {
    if (error instanceof WebhookVerificationError) return json(res, 400, { error: error.code });
    throw error;
  }
}

async function nonce(req: IncomingMessage, res: ServerResponse) {
  const body = parse(await readBody(req));
  if (typeof body?.address !== "string" || typeof body.chainId !== "number") return json(res, 400, { error: "INVALID_REQUEST" });
  const { message, nonce, expiresAt } = createSignIn({ domain: DOMAIN, uri: URI, address: body.address, chainId: body.chainId, statement: "Sign in to the MAXXING Node starter." });
  const now = Date.now();
  for (const [key, entry] of pending) if (entry.expiresAt < now) pending.delete(key);
  pending.set(nonce, { message, expiresAt: Date.parse(expiresAt) });
  json(res, 200, { nonce, message });
}

async function verify(req: IncomingMessage, res: ServerResponse) {
  const body = parse(await readBody(req));
  if (typeof body?.nonce !== "string" || typeof body.signature !== "string") return json(res, 400, { error: "INVALID_REQUEST" });
  const stored = pending.get(body.nonce);
  pending.delete(body.nonce); // each nonce works once
  if (!stored) return json(res, 400, { error: "UNKNOWN_NONCE" });
  // Always the stored message, never one the browser sends back.
  const { address } = verifySignIn({ message: stored.message, signature: body.signature, domain: DOMAIN, nonce: body.nonce });
  json(res, 200, { address }); // the address is proven: start your own session for it here
}

async function identity(req: IncomingMessage, res: ServerResponse) {
  const body = parse(await readBody(req));
  if (typeof body?.token !== "string") return json(res, 400, { error: "INVALID_REQUEST" });
  const user = await verifyIdentityToken(body.token, { appId: env("MAXXING_APP_ID") });
  json(res, 200, { id: user.sub, wallet: user.wallet, accounts: user.accounts.map(a => ({ provider: a.provider, username: a.username })) });
}

/**
 * Read-only Data API calls, sent on to MAXXING with your secret, so a mobile app never holds it. Only these reads pass; anything
 * else (such as managing alerts) stays server-side. Anyone who can reach this server can use these reads on your quota: put it
 * behind your own sign-in or rate limit before you deploy it.
 */
const READS = /^\/v1\/public\/(chains|search|prices|tokens|tokens\/[^/]+\/[^/]+(\/(candles|trades|holders))?)$/;
async function proxy(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (!READS.test(url.pathname)) return json(res, 404, { error: "NOT_FOUND" });
  const upstream = await fetch(`https://api.maxxing.ad${url.pathname}${url.search}`, { headers: { authorization: `Bearer ${env("MAXXING_SECRET_KEY")}` } });
  res.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") ?? "application/json",
    ...(upstream.headers.get("retry-after") ? { "retry-after": upstream.headers.get("retry-after")! } : {}),
  }).end(Buffer.from(await upstream.arrayBuffer()));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const read = url.pathname.startsWith("/v1/public/");
  if (read) {
    // The mobile starter can also run in a browser (Expo web), which asks first before sending the SDK's app-id header.
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "x-maxxing-app");
  }
  try {
    if (req.method === "OPTIONS" && read) return void res.writeHead(204).end();
    if (req.method === "POST" && url.pathname === "/webhooks/maxxing") return await webhook(req, res);
    if (req.method === "POST" && url.pathname === "/auth/nonce") return await nonce(req, res);
    if (req.method === "POST" && url.pathname === "/auth/verify") return await verify(req, res);
    if (req.method === "POST" && url.pathname === "/auth/identity") return await identity(req, res);
    if (req.method === "GET" && read) return await proxy(req, res, url);
    json(res, 404, { error: "NOT_FOUND" });
  } catch (error) {
    if (error instanceof SignInError) return json(res, 401, { error: error.code }); // WRONG_DOMAIN, EXPIRED, BAD_SIGNATURE, …
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: "FAILED" });
  }
});

server.listen(PORT, () => console.log(`Listening on http://localhost:${PORT} (sign-in for ${DOMAIN})`));

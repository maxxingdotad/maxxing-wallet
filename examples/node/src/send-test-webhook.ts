// npm run webhook:test: sends a signed "webhook.test" event to your running server (npm run server), the way MAXXING does,
// so you can try your webhook handler before adding the endpoint in the dashboard.
import { randomUUID } from "node:crypto";
import { signWebhookPayload } from "@maxxing/wallet-sdk/server";
import { env } from "./env.js";

const id = `evt_${randomUUID()}`;
const timestamp = Math.floor(Date.now() / 1000);
const body = JSON.stringify({ id, type: "webhook.test", createdAt: new Date().toISOString(), data: { webhook: "local", message: "Hello from the Node starter" } });

const response = await fetch(`http://localhost:${process.env.PORT || 3001}/webhooks/maxxing`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signWebhookPayload(env("MAXXING_WEBHOOK_SECRET"), id, timestamp, body),
  },
  body,
});
console.log(response.status, await response.text());

import WebSocket from "ws";
import { createMaxxingData, type MaxxingDataOptions } from "@maxxing/wallet-sdk/data";
import { env } from "./env.js";

type SocketFactory = NonNullable<MaxxingDataOptions["socket"]>;

/**
 * The MAXXING Data API with your app's secret. Every call sends `Authorization: Bearer mxsk_…`; the live stream opens with the
 * same header through the `ws` package (Node's own WebSocket can't send headers).
 */
export function maxxingData() {
  const secret = env("MAXXING_SECRET_KEY");
  const socket: SocketFactory = url => new WebSocket(url, { headers: { authorization: `Bearer ${secret}` } }) as unknown as ReturnType<SocketFactory>;
  return createMaxxingData({ secret, socket });
}

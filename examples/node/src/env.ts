import { existsSync, readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

// Reads .env (KEY=value lines) into process.env, without overriding values already set. No dependency needed.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trimStart().startsWith("#") && process.env[match[1]!] === undefined) process.env[match[1]!] = match[2]!.replace(/^(["'])(.*)\1$/, "$2");
  }
}

// Node 18 keeps Web Crypto under node:crypto; Node 20 and newer also have it as a global, which the SDK's sign-in helpers use.
if (!globalThis.crypto) Object.defineProperty(globalThis, "crypto", { value: webcrypto });

/** A value from .env, or a clear message when it is missing. */
export function env(name: string): string {
  const value = process.env[name];
  if (!value || value.includes("your_")) throw new Error(`Set ${name} in .env (copy .env.example; values come from developers.maxxing.ad).`);
  return value;
}

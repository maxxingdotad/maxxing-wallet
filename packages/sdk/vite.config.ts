import { resolve } from "node:path";
import { defineConfig } from "vite";

/** "use client" on the built React entry only; every other entry also runs on servers (/server, /siwe, /data). */
export const reactClientBanner = (chunk: { name: string; isEntry: boolean }) => chunk.isEntry && chunk.name === "react" ? '"use client";' : "";

/** Builds the published package. Chain data from the MAXXING registry is bundled in; the wallet libraries stay as dependencies. */
export default defineConfig({
  build: {
    target: "es2020",
    sourcemap: true,
    lib: { entry: { index: resolve(import.meta.dirname, "src/index.ts"), server: resolve(import.meta.dirname, "src/server.ts"), siwe: resolve(import.meta.dirname, "src/siwe.ts"), appearance: resolve(import.meta.dirname, "src/appearance.ts"), data: resolve(import.meta.dirname, "src/data.ts"), react: resolve(import.meta.dirname, "src/react.ts") }, formats: ["es"], fileName: (_format, name) => `${name}.js` },
    rollupOptions: {
      external: [/^react($|\/)/, /^@wallet-standard\//, /^@solana\//, /^@noble\//, "bs58"],
      // The React entry is client code: Next.js (App Router) and other React Server Components setups need "use client" at
      // the top of the built file to import it from a server component. Rollup drops a directive written in the source.
      output: { banner: reactClientBanner },
    },
  },
});

/**
 * The extension's release fingerprint, and the check of a copy against it.
 *
 *   tsx scripts/release-sums.ts                       writes store/out/SHA256SUMS: the store zips (run scripts/package.mjs first)
 *                                                     and every file of dist/chrome and dist/firefox, as chrome/<path>, firefox/<path>
 *   tsx scripts/release-sums.ts verify <copy> <SHA256SUMS> [--browser chrome|firefox]
 *                                                     compares a copy with a release: the .crx from the Chrome Web Store, a store zip,
 *                                                     or an installed extension's folder
 *
 * A store copy differs from the upload in two known ways, both left out of the comparison: the store adds its signature files
 * (_metadata/, META-INF/ for Firefox) and adds `update_url` (and sometimes `key`) to manifest.json. manifest.json is compared
 * with those two fields taken out; every other file must be byte for byte the release's.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

export type FileHashes = Record<string, string>;
export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (files: FileHashes): FileHashes => Object.fromEntries(Object.entries(files).sort(([a], [b]) => byPath(a, b)));

/** Every file under a folder, by forward-slash path. */
export function readFolder(dir: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  (function walk(folder: string) {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(relative(dir, path).split(sep).join("/"), readFileSync(path));
    }
  })(dir);
  return files;
}

/** The files of a zip, or of a .crx (a Chrome extension: a signed header, then a zip). Stored and deflated entries. */
export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  let data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.subarray(0, 4).toString("latin1") === "Cr24") {
    const version = data.readUInt32LE(4);
    // CRX3: magic, version, header size, header. (CRX2: magic, version, key length, signature length, key, signature.)
    const start = version === 3 ? 12 + data.readUInt32LE(8) : 16 + data.readUInt32LE(8) + data.readUInt32LE(12);
    data = data.subarray(start);
  }
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 0xffff); i--) if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("Not a zip or .crx file");
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const files = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error("Broken zip directory");
    const method = data.readUInt16LE(at + 10), packed = data.readUInt32LE(at + 20), nameLength = data.readUInt16LE(at + 28);
    const extra = data.readUInt16LE(at + 30), comment = data.readUInt16LE(at + 32), local = data.readUInt32LE(at + 42);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra + comment;
    if (name.endsWith("/")) continue;
    const body = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(body, body + packed);
    if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported zip method ${method}`);
    files.set(name, method === 8 ? inflateRawSync(raw) : raw);
  }
  return files;
}

/** Store additions that are not part of the build: signature folders. */
const STORE_ONLY = /^(_metadata|META-INF)\//;

/** manifest.json without what a store adds, written the way scripts/build.mjs writes it. */
export function normalizeManifest(bytes: Uint8Array): Uint8Array {
  const manifest = JSON.parse(Buffer.from(bytes).toString("utf8").replace(/^﻿/, "")) as Record<string, unknown>;
  delete manifest.update_url;
  delete manifest.key;
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
}

/** A copy's files as the release lists them: store-only files left out, manifest.json normalized, under `prefix` (chrome/). */
export function copyHashes(files: Map<string, Uint8Array>, prefix: string): FileHashes {
  const hashes: FileHashes = {};
  for (const [path, bytes] of files) {
    if (STORE_ONLY.test(path)) continue;
    hashes[`${prefix}${path}`] = sha256(path === "manifest.json" ? normalizeManifest(bytes) : bytes);
  }
  return sorted(hashes);
}

export function formatSums(files: FileHashes) {
  return Object.entries(sorted(files)).map(([path, hash]) => `${hash}  ${path}\n`).join("");
}

export function parseSums(text: string): FileHashes {
  const files: FileHashes = {};
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (!match) throw new Error(`SHA256SUMS line ${i + 1} is not "<sha256>  <path>"`);
    const path = match[2]!.replace(/^\.\//, "");
    if (path in files) throw new Error(`SHA256SUMS lists ${path} twice`);
    files[path] = match[1]!.toLowerCase();
  });
  return sorted(files);
}

export type Comparison = { match: boolean; missing: string[]; extra: string[]; different: string[]; same: number };

/** Compares a copy (paths under `prefix`) with the release's entries under the same prefix. */
export function compareCopy(release: FileHashes, copy: FileHashes, prefix: string): Comparison {
  const expected = Object.fromEntries(Object.entries(release).filter(([path]) => path.startsWith(prefix)));
  const missing = Object.keys(expected).filter(path => !(path in copy));
  const extra = Object.keys(copy).filter(path => !(path in expected));
  const different = Object.keys(expected).filter(path => path in copy && copy[path] !== expected[path]);
  const same = Object.keys(expected).length - missing.length - different.length;
  return { match: !missing.length && !extra.length && !different.length && same > 0, missing, extra, different, same };
}

/** The release's SHA256SUMS for a packaged build: the zips in `out`, and each browser's files. */
export function releaseSums(extensionDir: string, out = resolve(extensionDir, "store/out")): FileHashes {
  const files: FileHashes = {};
  for (const name of readdirSync(out)) if (name.endsWith(".zip")) files[name] = sha256(readFileSync(join(out, name)));
  for (const browser of ["chrome", "firefox"]) {
    for (const [path, bytes] of readFolder(resolve(extensionDir, "dist", browser))) files[`${browser}/${path}`] = sha256(bytes);
  }
  if (!Object.keys(files).some(name => name.endsWith(".zip"))) throw new Error("No store zips in store/out: run scripts/package.mjs first.");
  return sorted(files);
}

function main(args: string[]) {
  const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  if (!args.length) {
    const out = resolve(here, "store/out");
    writeFileSync(join(out, "SHA256SUMS"), formatSums(releaseSums(here, out)));
    console.log(`→ ${join(out, "SHA256SUMS")}`);
    return 0;
  }
  if (args[0] !== "verify" || args.length < 3) { console.error("Usage: tsx scripts/release-sums.ts [verify <.crx | .zip | folder> <SHA256SUMS> [--browser chrome|firefox]]"); return 2; }
  const copy = resolve(args[1]!), release = parseSums(readFileSync(resolve(args[2]!), "utf8"));
  const browser = args[args.indexOf("--browser") + 1] === "firefox" || (args.indexOf("--browser") < 0 && /\.xpi$|firefox/i.test(basename(copy))) ? "firefox" : "chrome";
  const files = statSync(copy).isDirectory() ? readFolder(copy) : readZip(readFileSync(copy));
  const result = compareCopy(release, copyHashes(files, `${browser}/`), `${browser}/`);
  for (const path of result.different) console.log(`different  ${path}`);
  for (const path of result.missing) console.log(`missing    ${path}`);
  for (const path of result.extra) console.log(`not in the release  ${path}`);
  console.log(result.match ? `MATCH: all ${result.same} files are the release's ${browser} build.` : `DIFFERENT: ${result.same} match, ${result.different.length} differ, ${result.missing.length} missing, ${result.extra.length} not in the release.`);
  return result.match ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

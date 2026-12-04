/**
 * The wallet's build fingerprint: the SHA-256 of every file a build writes, so anyone can check that wallet.maxxing.ad serves exactly
 * a released build of the public source (github.com/maxxingdotad/maxxing-wallet).
 *
 *  - Every build writes dist/build-manifest.json: the version, the public commit it was built from (when known) and each file's hash.
 *    The site serves it at https://wallet.maxxing.ad/build-manifest.json. The site's deploy builds the same source with the same
 *    lockfile, and names the release's commit when every file is that release's (scripts/verify-build.ts stamp).
 *  - Every release (tag wallet-v<version>) publishes SHA256SUMS: the same hashes in `sha256sum` format, with a build-provenance
 *    attestation from GitHub. `sha256sum -c SHA256SUMS` inside dist/ checks a rebuild against it.
 *  - scripts/verify-build.ts compares a folder, or the live site, with a release's SHA256SUMS.
 *
 * The manifest leaves itself out of its list (it can't hold its own hash) and holds no timestamp, so the same commit always builds the
 * same files. The commit is not part of any hashed file either: it is written only into the manifest, after the build.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const MANIFEST_FILE = "build-manifest.json";
/** The tag prefix of wallet releases in the public repository: wallet-v0.1.0. */
export const RELEASE_TAG_PREFIX = "wallet-v";
export const PUBLIC_REPOSITORY = "maxxingdotad/maxxing-wallet";
/** Files the host reads itself and never serves (Cloudflare's header rules): listed in SHA256SUMS, but not fetchable from the site. */
export const HOST_ONLY = new Set(["_headers", "_redirects", "_routes.json"]);

export type FileHashes = Record<string, string>;
export type BuildManifest = { schema: 1; app: "wallet"; version: string; commit: string | null; files: FileHashes };

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Byte order (what `LC_ALL=C sort` gives), so the list is the same on every machine. */
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (files: FileHashes): FileHashes => Object.fromEntries(Object.entries(files).sort(([a], [b]) => byPath(a, b)));

/** A path as SHA256SUMS writes it: relative, forward slashes, inside the folder. */
export function safePath(path: string) {
  const clean = path.replace(/^\.\//, "");
  if (!clean || clean.startsWith("/") || clean.includes("\\") || clean.split("/").some(part => part === ".." || part === "." || part === "")) throw new Error(`Not a path inside the build: ${path}`);
  return clean;
}

/** Every file under a folder with its SHA-256, by path. The manifest itself is left out. */
export function hashFolder(dir: string, skip: Iterable<string> = [MANIFEST_FILE]): FileHashes {
  const leaveOut = new Set(skip);
  const files: FileHashes = {};
  (function walk(folder: string) {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      const rel = relative(dir, path).split(sep).join("/");
      if (!leaveOut.has(rel)) files[rel] = sha256(readFileSync(path));
    }
  })(dir);
  return sorted(files);
}

/** SHA256SUMS in `sha256sum` format: "<hash>  <path>", one line per file, sorted by path. */
export function formatSums(files: FileHashes) {
  return Object.entries(sorted(files)).map(([path, hash]) => `${hash}  ${path}\n`).join("");
}

/** Reads SHA256SUMS (text or binary mode lines, "./" prefixes allowed). A malformed line or a repeated path is an error. */
export function parseSums(text: string): FileHashes {
  const files: FileHashes = {};
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (!match) throw new Error(`SHA256SUMS line ${i + 1} is not "<sha256>  <path>"`);
    const path = safePath(match[2]!);
    if (path in files) throw new Error(`SHA256SUMS lists ${path} twice`);
    files[path] = match[1]!.toLowerCase();
  });
  if (!Object.keys(files).length) throw new Error("SHA256SUMS lists no files");
  return sorted(files);
}

/**
 * The public commit a build comes from. MAXXING_SOURCE_COMMIT when a deploy states it; in the public repository's own CI, the commit
 * being built. Anywhere else (a local build, the private monorepo) nothing: a commit nobody can look up would prove nothing.
 */
export function buildCommit(env: Record<string, string | undefined> = process.env): string | null {
  const stated = env.MAXXING_SOURCE_COMMIT?.trim().toLowerCase();
  if (stated) { if (!COMMIT.test(stated)) throw new Error("MAXXING_SOURCE_COMMIT must be a full 40-character commit hash"); return stated; }
  const sha = env.GITHUB_SHA?.trim().toLowerCase();
  return env.GITHUB_REPOSITORY === PUBLIC_REPOSITORY && sha && COMMIT.test(sha) ? sha : null;
}

export function buildManifest(input: { version: string; commit: string | null; files: FileHashes }): BuildManifest {
  return parseManifest({ schema: 1, app: "wallet", version: input.version, commit: input.commit, files: input.files });
}

/** The manifest as published, keys in a fixed order, so it reads the same on every machine. */
export const manifestText = (manifest: BuildManifest) => JSON.stringify({ schema: manifest.schema, app: manifest.app, version: manifest.version, commit: manifest.commit, files: sorted(manifest.files) }, null, 2) + "\n";

/** Checks a manifest read from anywhere (the live site is not trusted to send one in shape). */
export function parseManifest(value: unknown): BuildManifest {
  const m = value as Partial<BuildManifest> | null;
  if (!m || typeof m !== "object") throw new Error("The build manifest is not an object");
  if (m.schema !== 1) throw new Error(`Unknown build manifest schema ${String(m.schema)}`);
  if (m.app !== "wallet") throw new Error("The build manifest is not the wallet's");
  if (typeof m.version !== "string" || !VERSION.test(m.version)) throw new Error("The build manifest has no valid version");
  if (m.commit !== null && (typeof m.commit !== "string" || !COMMIT.test(m.commit))) throw new Error("The build manifest's commit is not a full commit hash");
  if (!m.files || typeof m.files !== "object" || Array.isArray(m.files)) throw new Error("The build manifest has no file list");
  const files: FileHashes = {};
  for (const [path, hash] of Object.entries(m.files)) {
    if (typeof hash !== "string" || !HEX64.test(hash)) throw new Error(`The build manifest's hash for ${path} is not a SHA-256`);
    files[safePath(path)] = hash;
  }
  if (!Object.keys(files).length) throw new Error("The build manifest lists no files");
  return { schema: 1, app: "wallet", version: m.version, commit: m.commit ?? null, files: sorted(files) };
}

export type Comparison = {
  match: boolean;
  /** Files the release has that were not found (or, live, could not be fetched). */
  missing: string[];
  /** Files found that the release doesn't have. */
  extra: string[];
  different: { path: string; expected: string; actual: string }[];
  /** Files compared and equal. */
  same: number;
};

/** Compares what was found with what the release lists. Paths in `ignore` (files the host never serves) are left out of both. */
export function compareFiles(expected: FileHashes, actual: FileHashes, ignore: Iterable<string> = []): Comparison {
  const skip = new Set(ignore);
  const missing: string[] = [], extra: string[] = [], different: Comparison["different"] = [];
  let same = 0;
  for (const [path, hash] of Object.entries(expected)) {
    if (skip.has(path)) continue;
    const found = actual[path];
    if (found === undefined) missing.push(path);
    else if (found !== hash) different.push({ path, expected: hash, actual: found });
    else same++;
  }
  for (const path of Object.keys(actual)) if (!skip.has(path) && !(path in expected)) extra.push(path);
  return { match: !missing.length && !extra.length && !different.length && same > 0, missing, extra, different, same };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The live check: the site's manifest names its version; the release of that version says what every file must hash to; each file
// is fetched from the site and hashed here. The manifest's own list is compared too, but the files fetched are what decide.
// ---------------------------------------------------------------------------------------------------------------------------------

export type Release = { tag: string; url: string; commit: string | null; files: FileHashes };
export type LiveResult = {
  url: string;
  manifest: BuildManifest;
  release: Release;
  /** The files fetched from the site against the release. */
  served: Comparison;
  /** The site's manifest against the release (what the site says it is). */
  stated: Comparison;
  match: boolean;
};

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const github = (token?: string) => ({ accept: "application/vnd.github+json", "user-agent": "maxxing-wallet-verify/1", ...(token ? { authorization: `Bearer ${token}` } : {}) });

async function ok(response: Response, what: string) {
  if (!response.ok) throw new Error(`${what}: HTTP ${response.status}`);
  return response;
}

/** A release's SHA256SUMS and the commit its tag points to, from GitHub. */
export async function readRelease(repo: string, tag: string, request: Fetch = fetch, token?: string): Promise<Release> {
  const api = `https://api.github.com/repos/${repo}`;
  const release = await (await ok(await request(`${api}/releases/tags/${encodeURIComponent(tag)}`, { headers: github(token) }), `Release ${tag}`)).json() as { html_url?: string; assets?: { name?: string; browser_download_url?: string }[] };
  const asset = release.assets?.find(a => a.name === "SHA256SUMS");
  if (!asset?.browser_download_url) throw new Error(`Release ${tag} has no SHA256SUMS`);
  const sums = parseSums(await (await ok(await request(asset.browser_download_url, { headers: { "user-agent": "maxxing-wallet-verify/1" } }), "SHA256SUMS")).text());
  const commit = await request(`${api}/commits/${encodeURIComponent(tag)}`, { headers: { ...github(token), accept: "application/vnd.github.sha" } })
    .then(async r => (r.ok ? (await r.text()).trim() : null)).catch(() => null);
  return { tag, url: release.html_url ?? `https://github.com/${repo}/releases/tag/${tag}`, commit: commit && COMMIT.test(commit) ? commit : null, files: sums };
}

/**
 * The commit a deploy may state for a build made outside the public repository's CI (MAXXING's Cloudflare build, from the same
 * source and lockfile): the release's public commit, and only when every file is that release's file. Otherwise none.
 */
export function releaseCommitFor(files: FileHashes, release: Release): string | null {
  return release.commit && compareFiles(release.files, files).match ? release.commit : null;
}

/** Runs `work` over `items`, `limit` at a time. */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item); }));
}

/** Checks a live wallet against the release its manifest names (or `tag`, to check against a given release). */
export async function verifyLive(input: { url: string; repo?: string; tag?: string; fetch?: Fetch; token?: string }): Promise<LiveResult> {
  const request = input.fetch ?? fetch;
  const base = input.url.replace(/\/+$/, "");
  const manifest = parseManifest(await (await ok(await request(`${base}/${MANIFEST_FILE}`, { cache: "no-store" }), "The live build manifest")).json());
  const release = await readRelease(input.repo ?? PUBLIC_REPOSITORY, input.tag ?? `${RELEASE_TAG_PREFIX}${manifest.version}`, request, input.token);
  const served: FileHashes = {};
  await pool(Object.keys(release.files).filter(path => !HOST_ONLY.has(path)), 6, async path => {
    const response = await request(`${base}/${path.split("/").map(encodeURIComponent).join("/")}`, { cache: "no-store" }).catch(() => null);
    if (response?.ok) served[path] = sha256(new Uint8Array(await response.arrayBuffer()));
  });
  const servedResult = compareFiles(release.files, served, HOST_ONLY);
  const stated = compareFiles(release.files, manifest.files);
  return { url: base, manifest, release, served: servedResult, stated, match: servedResult.match && stated.match };
}

/** A comparison in plain lines, for the terminal and CI logs. */
export function describeComparison(c: Comparison) {
  if (c.match) return [`All ${c.same} files match.`];
  return [
    ...c.different.map(d => `different  ${d.path}\n           release ${d.expected}\n           found   ${d.actual}`),
    ...c.missing.map(path => `missing    ${path}`),
    ...c.extra.map(path => `not in the release  ${path}`),
    `${c.same} files match, ${c.different.length} differ, ${c.missing.length} missing, ${c.extra.length} not in the release.`,
  ];
}

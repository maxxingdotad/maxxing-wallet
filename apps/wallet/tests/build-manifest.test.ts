import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCommit, buildManifest, compareFiles, formatSums, hashFolder, HOST_ONLY, manifestText, MANIFEST_FILE, parseManifest, parseSums, releaseCommitFor, sha256, verifyLive,
} from "../build-manifest";

const enc = (s: string) => new TextEncoder().encode(s);
const FILES: Record<string, string> = { "index.html": "<html>frame</html>", "connect.html": "<html>window</html>", "assets/main-abc.js": "console.log(1)", _headers: "/*\n  X-Content-Type-Options: nosniff\n" };
const HASHES = Object.fromEntries(Object.entries(FILES).map(([path, body]) => [path, sha256(enc(body))]));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "wallet-build-"));
  for (const [path, body] of Object.entries(files)) { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), body); }
  return dir;
}

test("hashFolder hashes every file by forward-slash path, sorted, and leaves the manifest out", () => {
  const dir = folder({ ...FILES, [MANIFEST_FILE]: "{}" });
  try {
    const files = hashFolder(dir);
    assert.deepEqual(files, Object.fromEntries(Object.entries(HASHES).sort(([a], [b]) => (a < b ? -1 : 1))));
    assert.deepEqual(Object.keys(files), ["_headers", "assets/main-abc.js", "connect.html", "index.html"]);
    assert.equal(MANIFEST_FILE in files, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("SHA256SUMS round-trips through sha256sum's format, in byte order", () => {
  const text = formatSums(HASHES);
  assert.match(text, /^[0-9a-f]{64} {2}_headers\n/);
  assert.equal(text.split("\n").filter(Boolean).length, 4);
  assert.deepEqual(parseSums(text), parseSums(formatSums(parseSums(text))));
  // sha256sum's own output: "./" prefixes, binary-mode stars, CRLF and upper-case hex are all read.
  const fromTool = `${HASHES["index.html"]!.toUpperCase()} *./index.html\r\n${HASHES["connect.html"]}  ./connect.html\r\n`;
  assert.deepEqual(parseSums(fromTool), { "connect.html": HASHES["connect.html"], "index.html": HASHES["index.html"] });
});

test("parseSums refuses malformed lines, repeated paths, paths leaving the folder and an empty list", () => {
  assert.throws(() => parseSums("abc  index.html"), /line 1/);
  assert.throws(() => parseSums(`${HASHES["index.html"]}  index.html\n${HASHES["index.html"]}  ./index.html`), /twice/);
  assert.throws(() => parseSums(`${HASHES["index.html"]}  ../etc/passwd`), /inside the build/);
  assert.throws(() => parseSums(`${HASHES["index.html"]}  /index.html`), /inside the build/);
  assert.throws(() => parseSums("\n\n"), /no files/);
});

test("the manifest is the build's version, commit and hashes, with no timestamp, in a fixed key order", () => {
  const manifest = buildManifest({ version: "0.1.0", commit: COMMIT, files: HASHES });
  const text = manifestText(manifest);
  assert.deepEqual(Object.keys(JSON.parse(text)), ["schema", "app", "version", "commit", "files"]);
  assert.doesNotMatch(text, /20\d\d-\d\d-\d\d/);
  assert.equal(text, manifestText(buildManifest({ version: "0.1.0", commit: COMMIT, files: Object.fromEntries(Object.entries(HASHES).reverse()) })));
  assert.deepEqual(parseManifest(JSON.parse(text)), manifest);
});

test("parseManifest refuses a manifest out of shape (the live site is not trusted)", () => {
  const good = { schema: 1, app: "wallet", version: "0.1.0", commit: null, files: HASHES };
  assert.doesNotThrow(() => parseManifest(good));
  for (const bad of [null, [], { ...good, schema: 2 }, { ...good, app: "web" }, { ...good, version: "latest" }, { ...good, commit: "abc" }, { ...good, files: {} }, { ...good, files: { "index.html": "nothex" } }, { ...good, files: { "../x": HASHES["index.html"] } }])
    assert.throws(() => parseManifest(bad));
});

test("buildCommit: stated, or the public repository's own CI commit, never a private one", () => {
  assert.equal(buildCommit({ MAXXING_SOURCE_COMMIT: COMMIT.toUpperCase() }), COMMIT);
  assert.throws(() => buildCommit({ MAXXING_SOURCE_COMMIT: "abc123" }), /40-character/);
  assert.equal(buildCommit({ GITHUB_REPOSITORY: "maxxingdotad/maxxing-wallet", GITHUB_SHA: COMMIT }), COMMIT);
  assert.equal(buildCommit({ GITHUB_REPOSITORY: "someone/fork", GITHUB_SHA: COMMIT }), null);
  assert.equal(buildCommit({ WORKERS_CI_COMMIT_SHA: COMMIT }), null);
  assert.equal(buildCommit({}), null);
});

test("compareFiles names what differs, what is missing and what the release doesn't have", () => {
  assert.deepEqual(compareFiles(HASHES, HASHES), { match: true, missing: [], extra: [], different: [], same: 4 });
  const changed = { ...HASHES, "assets/main-abc.js": sha256(enc("evil()")), "assets/extra.js": sha256(enc("x")) };
  delete (changed as Record<string, string>)["connect.html"];
  const result = compareFiles(HASHES, changed);
  assert.equal(result.match, false);
  assert.deepEqual(result.missing, ["connect.html"]);
  assert.deepEqual(result.extra, ["assets/extra.js"]);
  assert.deepEqual(result.different.map(d => d.path), ["assets/main-abc.js"]);
  // Host-only files are left out on both sides; nothing compared is never a match.
  const served = { ...HASHES }; delete (served as Record<string, string>)._headers;
  assert.equal(compareFiles(HASHES, served, HOST_ONLY).match, true);
  assert.equal(compareFiles({}, {}).match, false);
});

/** A fake GitHub and wallet site: the release lists HASHES; `site` is what the wallet serves. */
function world(site: Record<string, string>, manifest: unknown) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    if (url === "https://wallet.example/build-manifest.json") return Response.json(manifest);
    if (url === "https://api.github.com/repos/maxxingdotad/maxxing-wallet/releases/tags/wallet-v0.1.0")
      return Response.json({ html_url: "https://github.com/maxxingdotad/maxxing-wallet/releases/tag/wallet-v0.1.0", assets: [{ name: "attestation.intoto.jsonl", browser_download_url: "https://dl/att" }, { name: "SHA256SUMS", browser_download_url: "https://dl/sums" }] });
    if (url === "https://dl/sums") return new Response(formatSums(HASHES));
    if (url === "https://api.github.com/repos/maxxingdotad/maxxing-wallet/commits/wallet-v0.1.0") return new Response(COMMIT);
    const path = url.startsWith("https://wallet.example/") ? decodeURIComponent(url.slice("https://wallet.example/".length)) : "";
    return path in site ? new Response(site[path]) : new Response("not found", { status: 404 });
  };
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}
const served = Object.fromEntries(Object.entries(FILES).filter(([path]) => path !== "_headers"));
const liveManifest = { schema: 1, app: "wallet", version: "0.1.0", commit: COMMIT, files: HASHES };

test("verifyLive: a site serving exactly the release matches, and _headers is never fetched", async () => {
  const { fetch, calls } = world(served, liveManifest);
  const result = await verifyLive({ url: "https://wallet.example/", fetch });
  assert.equal(result.match, true);
  assert.equal(result.release.tag, "wallet-v0.1.0");
  assert.equal(result.release.commit, COMMIT);
  assert.equal(result.served.same, 3);
  assert.equal(calls.includes("https://wallet.example/_headers"), false);
});

test("verifyLive: one changed file served is caught, even when the site's manifest claims the release", async () => {
  const { fetch } = world({ ...served, "assets/main-abc.js": "console.log('changed')" }, liveManifest);
  const result = await verifyLive({ url: "https://wallet.example", fetch });
  assert.equal(result.match, false);
  assert.equal(result.stated.match, true);
  assert.deepEqual(result.served.different.map(d => d.path), ["assets/main-abc.js"]);
});

test("verifyLive: a missing file, a manifest that disagrees, and a release without SHA256SUMS all fail", async () => {
  const missing = { ...served }; delete (missing as Record<string, string>)["connect.html"];
  assert.deepEqual((await verifyLive({ url: "https://wallet.example", fetch: world(missing, liveManifest).fetch })).served.missing, ["connect.html"]);
  const lying = await verifyLive({ url: "https://wallet.example", fetch: world(served, { ...liveManifest, files: { ...HASHES, "index.html": sha256(enc("other")) } }).fetch });
  assert.equal(lying.match, false);
  assert.equal(lying.served.match, true);
  const noSums = (async (url: string) => url.endsWith("/releases/tags/wallet-v0.1.0") ? Response.json({ assets: [] }) : world(served, liveManifest).fetch(url)) as typeof globalThis.fetch;
  await assert.rejects(verifyLive({ url: "https://wallet.example", fetch: noSums }), /no SHA256SUMS/);
});

test("releaseCommitFor: the release's commit only when every file is the release's", () => {
  const release = { tag: "wallet-v0.1.0", url: "https://github.com/maxxingdotad/maxxing-wallet/releases/tag/wallet-v0.1.0", commit: COMMIT, files: HASHES };
  assert.equal(releaseCommitFor({ ...HASHES }, release), COMMIT);
  assert.equal(releaseCommitFor({ ...HASHES, "assets/main-abc.js": sha256(enc("console.log(2)")) }, release), null);
  assert.equal(releaseCommitFor({ ...HASHES, "assets/extra.js": sha256(enc("x")) }, release), null);
  const fewer = { ...HASHES }; delete (fewer as Record<string, string>)["connect.html"];
  assert.equal(releaseCommitFor(fewer, release), null);
  assert.equal(releaseCommitFor({ ...HASHES }, { ...release, commit: null }), null);
});

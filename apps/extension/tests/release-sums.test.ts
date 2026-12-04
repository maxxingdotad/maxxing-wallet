import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { compareCopy, copyHashes, formatSums, normalizeManifest, parseSums, readZip, sha256 } from "../scripts/release-sums";

const manifest = JSON.stringify({ manifest_version: 3, name: "MAXXING Wallet", version: "0.1.0" }, null, 2) + "\n";
const BUILD = new Map<string, Uint8Array>([
  ["manifest.json", Buffer.from(manifest)],
  ["popup.html", Buffer.from("<html>popup</html>")],
  ["assets/popup-abc.js", Buffer.from("console.log('popup')")],
]);
const RELEASE = {
  "maxxing-wallet-chrome-0.1.0.zip": sha256(Buffer.from("zip")),
  ...Object.fromEntries([...BUILD].map(([path, bytes]) => [`chrome/${path}`, sha256(bytes)])),
  "firefox/manifest.json": sha256(Buffer.from("{}")),
};

/** A zip of these entries: odd ones stored, even ones deflated, as zip tools mix them. */
function zip(files: Map<string, Uint8Array>) {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0, n = 0;
  for (const [name, data] of files) {
    const method = n++ % 2 ? 0 : 8, body = method ? deflateRawSync(data) : Buffer.from(data), nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(method, 10); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body); centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
/** What the Chrome Web Store serves: a CRX3 header (magic, version 3, header size, header) in front of the zip. */
const crx = (inner: Buffer) => { const head = Buffer.alloc(12); head.write("Cr24", 0, "latin1"); head.writeUInt32LE(3, 4); head.writeUInt32LE(5, 8); return Buffer.concat([head, Buffer.from("proof"), inner]); };

test("a store zip with the release's files matches", () => {
  assert.equal(compareCopy(RELEASE, copyHashes(readZip(zip(BUILD)), "chrome/"), "chrome/").match, true);
});

test("the Web Store's .crx matches: its signature folder and the update_url it adds are left out", () => {
  const store = new Map(BUILD);
  store.set("manifest.json", Buffer.from(JSON.stringify({ ...JSON.parse(manifest), update_url: "https://clients2.google.com/service/update2/crx", key: "MIIB" })));
  store.set("_metadata/verified_contents.json", Buffer.from("[]"));
  const result = compareCopy(RELEASE, copyHashes(readZip(crx(zip(store))), "chrome/"), "chrome/");
  assert.deepEqual(result, { match: true, missing: [], extra: [], different: [], same: 3 });
});

test("a changed file, a missing file and an added file are each caught", () => {
  const changed = new Map(BUILD); changed.set("assets/popup-abc.js", Buffer.from("steal()"));
  assert.deepEqual(compareCopy(RELEASE, copyHashes(changed, "chrome/"), "chrome/").different, ["chrome/assets/popup-abc.js"]);
  const missing = new Map(BUILD); missing.delete("popup.html");
  assert.deepEqual(compareCopy(RELEASE, copyHashes(missing, "chrome/"), "chrome/").missing, ["chrome/popup.html"]);
  const added = new Map(BUILD); added.set("inject.js", Buffer.from("x"));
  assert.deepEqual(compareCopy(RELEASE, copyHashes(added, "chrome/"), "chrome/").extra, ["chrome/inject.js"]);
  // A manifest change other than update_url/key (a new permission) is a difference.
  const permission = new Map(BUILD); permission.set("manifest.json", Buffer.from(JSON.stringify({ ...JSON.parse(manifest), permissions: ["<all_urls>"] }, null, 2) + "\n"));
  assert.deepEqual(compareCopy(RELEASE, copyHashes(permission, "chrome/"), "chrome/").different, ["chrome/manifest.json"]);
});

test("normalizeManifest writes the build's own format, so an untouched manifest keeps its hash", () => {
  assert.equal(sha256(normalizeManifest(Buffer.from(manifest))), sha256(Buffer.from(manifest)));
  assert.equal(sha256(normalizeManifest(Buffer.from(`﻿${JSON.stringify(JSON.parse(manifest))}`))), sha256(Buffer.from(manifest)));
});

test("SHA256SUMS round-trips and keeps zips and per-browser files apart", () => {
  const text = formatSums(RELEASE);
  assert.deepEqual(parseSums(text), parseSums(formatSums(parseSums(text))));
  assert.equal(compareCopy(parseSums(text), copyHashes(BUILD, "chrome/"), "chrome/").match, true);
  assert.throws(() => parseSums("nope"), /line 1/);
});

test("readZip refuses something that is not a zip", () => {
  assert.throws(() => readZip(Buffer.from("hello, not a zip at all, just some text here")), /Not a zip/);
});

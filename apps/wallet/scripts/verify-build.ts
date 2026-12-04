/**
 * Checks a wallet build against a release (build-manifest.ts says what each file is).
 *
 *   tsx scripts/verify-build.ts sums dist                     prints SHA256SUMS for a build folder (what a release publishes)
 *   tsx scripts/verify-build.ts check dist SHA256SUMS         compares a build folder (and its manifest) with a release's SHA256SUMS
 *   tsx scripts/verify-build.ts live [https://wallet.maxxing.ad] [--tag wallet-v0.1.0] [--repo owner/name]
 *                                                             fetches every file from the live site and compares it with the release
 *   tsx scripts/verify-build.ts stamp dist                    a deploy's last step: when every file in dist is the release of its
 *                                                             version, writes that release's public commit into build-manifest.json
 *
 * Exits 1 when anything differs (stamp never does: a build that isn't a release still deploys, and the live check reports it).
 * GITHUB_TOKEN, when set, is sent to GitHub's API (a higher rate limit; nothing else needs it).
 */
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compareFiles, describeComparison, formatSums, hashFolder, MANIFEST_FILE, manifestText, parseManifest, parseSums, PUBLIC_REPOSITORY, readRelease, releaseCommitFor, RELEASE_TAG_PREFIX, verifyLive } from "../build-manifest";

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest.splice(i, 2)[1] : undefined; };

async function main() {
  if (command === "sums") {
    const out = flag("out");
    const sums = formatSums(hashFolder(resolve(rest[0] ?? "dist")));
    if (out) writeFileSync(out, sums); else process.stdout.write(sums);
    return 0;
  }
  if (command === "check") {
    const dir = resolve(rest[0] ?? "dist");
    const expected = parseSums(readFileSync(resolve(rest[1] ?? "SHA256SUMS"), "utf8"));
    const files = compareFiles(expected, hashFolder(dir));
    console.log(`Files in ${dir}:`);
    for (const line of describeComparison(files)) console.log(`  ${line}`);
    let match = files.match;
    if (existsSync(join(dir, MANIFEST_FILE))) {
      const manifest = parseManifest(JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8")));
      const stated = compareFiles(expected, manifest.files);
      console.log(`${MANIFEST_FILE} (version ${manifest.version}${manifest.commit ? `, commit ${manifest.commit}` : ""}):`);
      for (const line of describeComparison(stated)) console.log(`  ${line}`);
      match &&= stated.match;
    }
    console.log(match ? "MATCH: this build is the release." : "DIFFERENT: this build is not the release.");
    return match ? 0 : 1;
  }
  if (command === "stamp") {
    const dir = resolve(rest[0] ?? "dist");
    const manifest = parseManifest(JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8")));
    if (manifest.commit) { console.log(`${MANIFEST_FILE} already names commit ${manifest.commit}.`); return 0; }
    const tag = `${RELEASE_TAG_PREFIX}${manifest.version}`;
    const release = await readRelease(PUBLIC_REPOSITORY, tag, fetch, process.env.GITHUB_TOKEN || undefined).catch((error: unknown) => {
      console.warn(`Release ${tag} could not be read (${error instanceof Error ? error.message : error}); ${MANIFEST_FILE} names no commit.`);
      return null;
    });
    if (!release) return 0;
    const files = hashFolder(dir);
    const commit = releaseCommitFor(files, release);
    if (!commit) {
      console.warn(`DIFFERENT: this build is not release ${tag}; ${MANIFEST_FILE} names no commit and the live check will report it.`);
      for (const line of describeComparison(compareFiles(release.files, files))) console.warn(`  ${line}`);
      return 0;
    }
    writeFileSync(join(dir, MANIFEST_FILE), manifestText({ ...manifest, commit }));
    console.log(`MATCH: this build is release ${tag}; ${MANIFEST_FILE} names its commit ${commit}.`);
    return 0;
  }
  if (command === "live") {
    const tag = flag("tag"), repo = flag("repo");
    const url = rest[0] ?? "https://wallet.maxxing.ad";
    const result = await verifyLive({ url, tag, repo, token: process.env.GITHUB_TOKEN || undefined });
    console.log(`${result.url} says version ${result.manifest.version}${result.manifest.commit ? `, commit ${result.manifest.commit}` : ", commit not stated"}.`);
    console.log(`Release ${result.release.tag}${result.release.commit ? ` (commit ${result.release.commit})` : ""}: ${result.release.url}`);
    console.log("Files served by the site:");
    for (const line of describeComparison(result.served)) console.log(`  ${line}`);
    console.log("The site's build manifest:");
    for (const line of describeComparison(result.stated)) console.log(`  ${line}`);
    console.log(result.match ? `MATCH: ${result.url} serves exactly release ${result.release.tag}.` : `DIFFERENT: ${result.url} does not serve release ${result.release.tag}.`);
    return result.match ? 0 : 1;
  }
  console.error("Usage: tsx scripts/verify-build.ts sums <dir> [--out SHA256SUMS] | check <dir> <SHA256SUMS> | live [url] [--tag wallet-v<version>] [--repo owner/name] | stamp <dir>");
  return 2;
}

main().then(code => process.exit(code), error => { console.error(error instanceof Error ? error.message : error); process.exit(2); });

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSESS_DAYS, DEFAULT_FIRST_REPLY_HOURS, DEFAULT_REWARDS, DEFAULT_SECURITY_CONTACT, SECURITY_PAGE, securityProgram, securityTxt } from "../src/security-txt";

const NOW = new Date("2026-12-04T15:30:45.123Z");
const lines = (text: string) => text.split("\n");

test("security.txt has exactly the RFC 9116 fields, in order, with the default contact", () => {
  const text = securityTxt({ site: "https://maxxing.ad", now: NOW });
  const fields = lines(text).filter(line => line && !line.startsWith("#"));
  assert.deepEqual(fields, [
    "Contact: mailto:support@maxxing.ad",
    `Contact: ${SECURITY_PAGE}#report`,
    "Expires: 2027-06-02T00:00:00Z",
    `Acknowledgments: ${SECURITY_PAGE}#thanks`,
    "Preferred-Languages: en",
    "Canonical: https://maxxing.ad/.well-known/security.txt",
    `Policy: ${SECURITY_PAGE}`,
  ]);
  assert.ok(text.endsWith("\n"));
  assert.ok(!text.includes("Encryption:"));
});

test("Expires is ISO without milliseconds, rounded to UTC midnight and under a year ahead", () => {
  const text = securityTxt({ site: "https://maxxing.ad", now: NOW });
  const expires = /^Expires: (.+)$/m.exec(text)![1]!;
  assert.match(expires, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
  const ms = Date.parse(expires) - NOW.getTime();
  assert.ok(ms > 0 && ms < 365 * 86_400_000, String(ms));
  // The same all day, so it caches well.
  assert.equal(securityTxt({ site: "https://maxxing.ad", now: new Date("2026-12-04T00:00:00Z") }), securityTxt({ site: "https://maxxing.ad", now: new Date("2026-12-04T23:59:59Z") }));
  // Built files (developers, wallet) say 360 days: still under a year.
  const built = /^Expires: (.+)$/m.exec(securityTxt({ site: "https://maxxing.ad", now: NOW, days: 360 }))![1]!;
  assert.ok(Date.parse(built) - NOW.getTime() < 365 * 86_400_000);
});

test("each site lists its own address as Canonical, with no doubled slash", () => {
  for (const site of ["https://developers.maxxing.ad", "https://wallet.maxxing.ad/"])
    assert.ok(securityTxt({ site, now: NOW }).includes(`Canonical: ${site.replace(/\/+$/, "")}/.well-known/security.txt\n`), site);
});

test("an Encryption line appears only for an https link", () => {
  const key = "https://maxxing.ad/pgp.asc";
  const withKey = securityTxt({ site: "https://maxxing.ad", values: { "security.encryption": key }, now: NOW });
  assert.ok(withKey.includes(`Encryption: ${key}\n`));
  for (const bad of ["http://maxxing.ad/pgp.asc", "javascript:alert(1)", "", "   ", 5, null])
    assert.ok(!securityTxt({ site: "https://maxxing.ad", values: { "security.encryption": bad }, now: NOW }).includes("Encryption:"), String(bad));
});

test("the contact: an email becomes mailto, an https page stays itself, anything else is the default", () => {
  const contact = (value: unknown) => /^Contact: (.+)$/m.exec(securityTxt({ site: "https://maxxing.ad", values: { "security.contact": value }, now: NOW }))![1];
  assert.equal(contact("security@maxxing.example"), "mailto:security@maxxing.example");
  assert.equal(contact("  security@maxxing.example  "), "mailto:security@maxxing.example");
  assert.equal(contact("https://help.maxxing.example/report"), "https://help.maxxing.example/report");
  for (const bad of ["javascript:x", "javascript:x@y.example", "http://plain.example", "call us", "", 42, undefined])
    assert.equal(contact(bad), `mailto:${DEFAULT_SECURITY_CONTACT}`, String(bad));
  assert.equal(DEFAULT_SECURITY_CONTACT, "support@maxxing.ad");
  assert.equal(securityProgram({ "security.contact": "https://help.maxxing.example/report" }).contactHref, "https://help.maxxing.example/report");
});

test("the bounty page as the contact is not listed twice", () => {
  const text = securityTxt({ site: "https://maxxing.ad", values: { "security.contact": `${SECURITY_PAGE}#report` }, now: NOW });
  assert.equal(lines(text).filter(line => line.startsWith("Contact:")).length, 1);
});

test("rewards: defaults, a reversed range is sorted, missing and negative values fall back", () => {
  const defaults = securityProgram({});
  assert.equal(defaults.enabled, true);
  assert.deepEqual(defaults.rewards.map(r => r.severity), ["critical", "high", "medium", "low"]);
  for (const r of defaults.rewards) assert.deepEqual({ min: r.min, max: r.max }, DEFAULT_REWARDS[r.severity]);
  assert.equal(defaults.firstReplyHours, DEFAULT_FIRST_REPLY_HOURS);
  assert.equal(defaults.assessDays, DEFAULT_ASSESS_DAYS);

  const program = securityProgram({
    "security.bounty.criticalMin": 30_000, "security.bounty.criticalMax": 10_000, // reversed
    "security.bounty.highMin": -5, // negative: default
    "security.bounty.highMax": "lots", // not a number: default
    "security.bounty.mediumMin": 100.4, // rounded
    "security.firstReplyHours": 0, "security.assessDays": -3, // unusable: defaults
  });
  const by = Object.fromEntries(program.rewards.map(r => [r.severity, r]));
  assert.deepEqual([by.critical!.min, by.critical!.max], [10_000, 30_000]);
  assert.deepEqual([by.high!.min, by.high!.max], [DEFAULT_REWARDS.high.min, DEFAULT_REWARDS.high.max]);
  assert.equal(by.medium!.min, 100);
  assert.equal(by.medium!.max, DEFAULT_REWARDS.medium.max);
  assert.equal(program.firstReplyHours, DEFAULT_FIRST_REPLY_HOURS);
  assert.equal(program.assessDays, DEFAULT_ASSESS_DAYS);
  assert.ok(program.rewards.every(r => r.min <= r.max));
});

test("the hall of thanks: names, https links kept, other links dropped, junk skipped", () => {
  const { thanks } = securityProgram({ "security.bounty.thanks": ["Ada Example|https://ada.example", "Bob|http://bob.example", "Cy", "|https://nameless.example", 7, "Di | https://di.example "] });
  assert.deepEqual(thanks, [
    { name: "Ada Example", url: "https://ada.example" },
    { name: "Bob", url: null },
    { name: "Cy", url: null },
    { name: "Di", url: "https://di.example" },
  ]);
  assert.deepEqual(securityProgram({ "security.bounty.thanks": "not a list" }).thanks, []);
});

test("enabled defaults to true and respects false", () => {
  assert.equal(securityProgram({}).enabled, true);
  assert.equal(securityProgram({ "security.bounty.enabled": true }).enabled, true);
  assert.equal(securityProgram({ "security.bounty.enabled": false }).enabled, false);
  assert.equal(securityProgram({ "security.bounty.enabled": "no" }).enabled, true);
});

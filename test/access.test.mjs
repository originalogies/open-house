import test from "node:test";
import assert from "node:assert/strict";
import { isAllowed, normalizeEmail, normalizeDomain, makeSession, readSession } from "../netlify/lib/shared.mjs";

process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.SESSION_SECRET = "x".repeat(40);
const access = { emails: ["guest@gmail.com"], domains: ["synergyrealtors.com"] };

test("allowlist rules", () => {
  assert.ok(isAllowed("Agent@SynergyRealtors.com", access));      // domain, case-insensitive
  assert.ok(isAllowed("guest@gmail.com", access));                  // exact email
  assert.ok(isAllowed("boss@synergyrealtors.com", { emails: [], domains: [] })); // admin
  assert.ok(!isAllowed("other@gmail.com", access));
  assert.ok(!isAllowed("a@evil-synergyrealtors.com", access));      // no suffix tricks
  assert.ok(!isAllowed("a@sub.synergyrealtors.com", access));       // exact domain only
  assert.ok(!isAllowed("a@synergyrealtors.com", { emails: [], domains: [] })); // deny by default
});

test("normalizers", () => {
  assert.equal(normalizeEmail(" A@B.com "), "a@b.com");
  assert.equal(normalizeEmail("nope"), null);
  assert.equal(normalizeDomain("@Synergyrealtors.com"), "synergyrealtors.com");
  assert.equal(normalizeDomain("bad domain"), null);
});

test("session cookie signing", () => {
  const v = makeSession({ email: "a@b.com", name: "A" });
  const req = (c) => new Request("https://x.test/", { headers: { cookie: `oh_session=${c}` } });
  assert.equal(readSession(req(v)).email, "a@b.com");
  assert.equal(readSession(req(v.slice(0, -2) + "xx")), null);       // tampered
  assert.equal(readSession(req("e30." + v.split(".")[1])), null);    // body swapped
});

import { overlaps, openRequestsOf } from "../netlify/lib/requests.mjs";

test("open requests count only open houses that haven't happened yet", () => {
  const me = "kelly@x.com", r = (iso, status, email = me) => ({ iso, status, agent: { email } });
  const all = [
    ...Array.from({ length: 30 }, (_, i) => r(`2025-0${(i % 9) + 1}-10`, "approved")), // imported history
    r("2026-10-23", "approved"), r("2026-10-25", "pending"), r("2026-10-25", "declined"), r("2026-10-31", "pending", "other@x.com"),
  ];
  assert.deepEqual(openRequestsOf(all, me, "2026-10-23").map((x) => x.iso), ["2026-10-23", "2026-10-25"]); // today still counts
});
import { fmtArrival, fmtRange, addDays, chicagoToUtc, fmtReceived, fmtHour, fmt24, onStep, chicagoNow } from "../netlify/lib/time.mjs";

test("overlap rules", () => {
  const a = { mls: "1", iso: "2026-10-10", from: 10, to: 12 };
  assert.ok(overlaps(a, { mls: "1", iso: "2026-10-10", from: 11, to: 13 }));
  assert.ok(!overlaps(a, { mls: "1", iso: "2026-10-10", from: 12, to: 14 }));   // back to back is fine
  assert.ok(!overlaps(a, { mls: "1", iso: "2026-10-11", from: 10, to: 12 }));
  assert.ok(!overlaps(a, { mls: "2", iso: "2026-10-10", from: 10, to: 12 }));
  // Half hours: 10:00 to 12:00 and 11:30 to 1:00 overlap; 12:00 to 12:30 starts right as it ends.
  assert.ok(overlaps(a, { mls: "1", iso: "2026-10-10", from: 11.5, to: 13 }));
  assert.ok(!overlaps(a, { mls: "1", iso: "2026-10-10", from: 12, to: 12.5 }));
});

test("time helpers", () => {
  assert.equal(fmtRange(10, 12), "10:00 AM to 12:00 PM");
  assert.equal(fmtArrival(10), "9:30 AM");
  assert.equal(fmtArrival(13), "12:30 PM");
  assert.equal(addDays("2026-10-09", 1), "2026-10-10");
  assert.equal(chicagoToUtc("2026-10-10", 10).toISOString(), "2026-10-10T15:00:00.000Z"); // CDT
  assert.equal(chicagoToUtc("2026-11-07", 10).toISOString(), "2026-11-07T16:00:00.000Z"); // CST
  assert.match(fmtReceived(Date.UTC(2026, 9, 3, 19, 15)), /^Oct 3, 2026 at 2:15 PM CT$/);
  // Open houses go in half hours: 13.5 is 1:30 PM.
  assert.equal(fmtRange(13.5, 15), "1:30 PM to 3:00 PM");
  assert.equal(fmtHour(11.5), "11:30 AM");
  assert.equal(fmtHour(12.5), "12:30 PM");
  assert.equal(fmtArrival(13.5), "1:00 PM");
  assert.deepEqual([fmt24(9), fmt24(13.5)], ["09:00", "13:30"]);
  assert.equal(chicagoToUtc("2026-10-10", 13.5).toISOString(), "2026-10-10T18:30:00.000Z"); // CDT
  assert.equal(chicagoToUtc("2026-11-07", 9.5).toISOString(), "2026-11-07T15:30:00.000Z");  // CST
  assert.deepEqual([onStep(13), onStep(13.5), onStep(13.25), onStep(NaN), onStep(Number("x"))], [true, true, false, false, false]);
  assert.deepEqual(chicagoNow(new Date("2026-10-10T18:45:00Z")), { date: "2026-10-10", hour: 13, minute: 45, at: 13.75 });
});

import { getWeek, openDays, dayKeyOf, weekSatOf, DAY_KEYS } from "../netlify/lib/week.mjs";
import { normalize, openHouseBlocks } from "../netlify/lib/listings.mjs";

test("weekend rolls over at Friday 5 PM Central", () => {
  assert.equal(getWeek(new Date("2026-10-05T17:00:00Z")).satIso, "2026-10-10");   // Monday
  assert.equal(getWeek(new Date("2026-10-09T21:59:00Z")).satIso, "2026-10-10");   // Fri 4:59 PM CDT
  assert.equal(getWeek(new Date("2026-10-09T22:01:00Z")).satIso, "2026-10-17");   // Fri 5:01 PM CDT
  assert.equal(getWeek(new Date("2026-10-10T18:00:00Z")).satIso, "2026-10-17");   // Saturday
  const w = getWeek(new Date("2026-10-05T17:00:00Z"));
  assert.equal(w.days.sun.date, "Oct 11");
  assert.equal(w.closesLabel, "Friday, Oct 9 at 5:00 PM");
});

test("the week runs Monday to Sunday, and agents can request the days still ahead", () => {
  const w = getWeek(new Date("2026-10-07T15:00:00Z")); // Wednesday Oct 7, 10 AM Central
  assert.deepEqual(DAY_KEYS.map((k) => w.days[k].iso), ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"]);
  assert.equal(w.days.wed.label, "Wednesday");
  assert.equal(w.label, "Oct 5 to Oct 11");
  assert.deepEqual(openDays(w, new Date("2026-10-07T15:00:00Z")), ["wed", "thu", "fri", "sat", "sun"]); // today still has hours
  assert.deepEqual(openDays(w, new Date("2026-10-07T23:10:00Z")), ["wed", "thu", "fri", "sat", "sun"]); // 6:10 PM: 6:30 to 7:00 can still start
  assert.deepEqual(openDays(w, new Date("2026-10-07T23:30:00Z")), ["thu", "fri", "sat", "sun"]);      // 6:30 PM: today's done
  assert.deepEqual(["2026-10-05", "2026-10-07", "2026-10-10", "2026-10-11"].map(dayKeyOf), ["mon", "wed", "sat", "sun"]);
  assert.deepEqual(["2026-10-05", "2026-10-10", "2026-10-11"].map(weekSatOf), ["2026-10-10", "2026-10-10", "2026-10-10"]);
});

test("Repliers listing mapping", () => {
  const n = normalize({ mlsNumber: 123, listPrice: 5950000, daysOnMarket: 50, images: ["ntreismls/IMG-1.jpg"],
    address: { streetNumber: "2006", streetName: "Nighthawk", streetSuffix: "Court", city: "Westlake", zip: "76262-1234" },
    map: { latitude: 32.97, longitude: -97.18 }, details: { numBedrooms: 4, numBathrooms: 6, sqft: "6,331" } });
  assert.deepEqual([n.mls, n.addr, n.zip, n.sf, n.ba, n.img], ["123", "2006 Nighthawk Court", "76262", 6331, 6, "ntreismls/IMG-1.jpg"]);
  assert.deepEqual([n.lat, n.lng], [32.97, -97.18]);   // the minus sign stays: -97.18 is Texas, 97.18 is China
  // Bathrooms are full.half as on the MLS: Repliers' total of 9 with 3 half baths is 6.3; no half baths, the total.
  const ba = (d) => normalize({ details: d }).ba;
  assert.deepEqual([ba({ numBathrooms: 9, numBathroomsHalf: 3 }), ba({ numBathrooms: 3, numBathroomsHalf: 1 }), ba({ numBathrooms: 6, numBathroomsHalf: 0 }), ba({ numBathrooms: 4 }), ba({ numBathrooms: 1, numBathroomsHalf: 2 })],
    [6.3, 2.1, 6, 4, 1]); // more half baths than the total is bad data: keep the total
  assert.deepEqual([normalize({ map: { latitude: "32.978088", longitude: "-97.18720096" } }).lng, normalize({}).lat], [-97.18720096, 0]);
  const w = getWeek(new Date("2026-10-05T17:00:00Z"));
  // Repliers sends UTC times: 15:00Z on Oct 10 is 10:00 AM Central. Deleted entries are ignored.
  const oh = openHouseBlocks({ openHouse: [
    { startTime: "2026-10-10T15:00:00.000-00:00", endTime: "2026-10-10T17:30:00.000-00:00", status: "Active" },
    { startTime: "2026-10-11T18:00:00.000-00:00", endTime: "2026-10-11T20:00:00.000-00:00", status: "Deleted" },
    { startTime: "2026-10-03T15:00:00.000-00:00", endTime: "2026-10-03T17:00:00.000-00:00", status: "Active" },
  ] }, w);
  assert.deepEqual(oh, [{ day: "sat", from: 10, to: 12.5 }]); // 10:00 AM to 12:30 PM, in half hours
});

import { cutoffInfo, normalizeCutoff } from "../netlify/lib/week.mjs";

test("configurable cutoff", () => {
  const wed = { enabled: true, day: 3, time: "12:30" };
  const w = getWeek(new Date("2026-10-05T17:00:00Z"), wed);                 // Monday: still before Wed noon
  assert.equal(w.satIso, "2026-10-10");
  assert.equal(w.closesLabel, "Wednesday, Oct 7 at 12:30 PM");
});

test("cutoff rolls the weekend, and turning it off keeps the weekend open", () => {
  const wed = { enabled: true, day: 3, time: "12:30" };
  assert.equal(getWeek(new Date("2026-10-07T18:00:00Z"), wed).satIso, "2026-10-17");
  const off = { enabled: false, day: 5, time: "17:00" };
  assert.equal(getWeek(new Date("2026-10-09T23:00:00Z"), off).satIso, "2026-10-10"); // Friday evening, still this weekend
  assert.equal(getWeek(new Date("2026-10-10T20:00:00Z"), off).satIso, "2026-10-10"); // Saturday, weekend in progress
  assert.equal(getWeek(new Date("2026-10-11T20:00:00Z"), off).satIso, "2026-10-10"); // Sunday afternoon
  assert.equal(getWeek(new Date("2026-10-12T01:00:00Z"), off).satIso, "2026-10-17"); // Sunday 8 PM CDT, over
  assert.equal(cutoffInfo("2026-10-10", off).label, "Sunday, Oct 11 at 7:00 PM");
  assert.equal(cutoffInfo("2026-10-10", { enabled: true, day: 0, time: "08:00" }).label, "Sunday, Oct 11 at 8:00 AM");
  assert.equal(normalizeCutoff({ day: 9, time: "17:00" }), null);
  assert.equal(normalizeCutoff({ day: 5, time: "5pm" }), null);
});

import { sessionCookie, clearCookie } from "../netlify/lib/shared.mjs";

test("session cookie is Secure on https only", () => {
  const https = new Request("https://open-house.synergyrealtors.com/api/auth/google");
  const local = new Request("http://localhost:8888/api/auth/google");
  assert.match(sessionCookie("v", https), /; Secure;/);
  assert.doesNotMatch(sessionCookie("v", local), /Secure/);
  assert.match(sessionCookie("v", local), /HttpOnly; SameSite=Lax/);
  assert.match(clearCookie(https), /Secure/);
  assert.doesNotMatch(clearCookie(local), /Secure/);
});

import { siteFor, SITE } from "../netlify/lib/email.mjs";

test("email links only point at trusted sites", () => {
  assert.equal(siteFor("http://localhost:8888"), "http://localhost:8888");
  assert.equal(siteFor(SITE), SITE);
  assert.equal(siteFor("https://evil.example.com"), SITE);
  assert.equal(siteFor("http://localhost.evil.com"), SITE);
});

import { BOARD_AGENT_IDS, mlsChangedAt } from "../netlify/lib/listings.mjs";
test("board agent ids are zero-padded like Repliers stores them", () => {
  assert.deepEqual(BOARD_AGENT_IDS, ["0492946", "0560617"]);
});

test("Repliers' updatedOn is Central time labeled as UTC", () => {
  // Seen Oct 28 2026: changed at 12:13 AM CDT, sent as 00:13 "UTC", taken in by Repliers at 05:46Z.
  assert.equal(mlsChangedAt("2026-10-28T00:13:31.000-00:00", "2026-10-28T05:46:07.658Z"), "2026-10-28T05:13:31.000Z");
  assert.equal(mlsChangedAt("2026-11-07T09:30:00.000-00:00", "2026-11-07T16:00:00Z"), "2026-11-07T15:30:00.000Z"); // CST
  // If Repliers starts sending real UTC, reading it as Central would come after Repliers took it in, so the label stands.
  assert.equal(mlsChangedAt("2026-10-28T05:13:31.000Z", "2026-10-28T05:46:07.658Z"), "2026-10-28T05:13:31.000Z");
  assert.equal(mlsChangedAt("2026-10-28T00:13:31.000-00:00"), "2026-10-28T05:13:31.000Z"); // no repliersUpdatedOn
  assert.deepEqual([mlsChangedAt("2026-10-28"), mlsChangedAt(""), mlsChangedAt(undefined)], ["2026-10-28", null, null]);
});

import { historyFor } from "../netlify/lib/requests.mjs";
test("agent history shows only their own requests, with no private details", () => {
  const listing = { addr: "1 Main St", city: "Southlake", zip: "76092", img: "x.jpg", access: "Gate 1234" };
  const all = [
    { id: "a", status: "approved", mls: "1", iso: "2026-10-03", from: 9, to: 11, listing, agent: { email: "me@synergyrealtors.com" }, access: "Gate 1234", phone: "555", createdAt: 1 },
    { id: "b", status: "declined", mls: "1", iso: "2026-10-24", from: 13, to: 15, listing, agent: { email: "Me@SynergyRealtors.com" }, createdAt: 2 },
    { id: "c", status: "approved", mls: "1", iso: "2026-10-24", from: 9, to: 11, listing, agent: { email: "other@synergyrealtors.com" }, createdAt: 3 },
  ];
  const h = historyFor(all, "me@synergyrealtors.com");
  assert.deepEqual(h.map((r) => r.id), ["b", "a"]);                 // own only (any case), newest first
  assert.equal(h[1].time, "9:00 AM to 11:00 AM");
  assert.ok(!JSON.stringify(h).includes("1234"));                    // access details never included
  assert.ok(h.every((r) => !("agent" in r) && !("phone" in r)));
  assert.deepEqual(historyFor(all, ""), []);
});

import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// The Open House Finder (netlify/lib/finder.mjs, /api/finder): every open house on the MLS in the cities and
// neighborhoods an agent picks, against a stand-in Repliers.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.REPLIERS_API_KEY = "repliers-key";
delete process.env.DOCUSEAL_API_KEY;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-finder-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

// UTC times, as Repliers sends them: 19:00Z on Dec 12 is 1:00 PM Central.
const oh = (date, start, end, extra = {}, endDate = date) => ({ date, startTime: `${date}T${start}:00.000-00:00`, endTime: `${endDate}T${end}:00.000-00:00`, type: "Public", status: null, ...extra });
const home = (mls, extra = {}) => ({
  mlsNumber: mls, type: "Sale", listPrice: 1500000, status: "A",
  address: { streetNumber: "100", streetName: "Main", streetSuffix: "Street", city: "Southlake", zip: "76092", neighborhood: "Timarron Add" },
  map: { latitude: 32.94, longitude: -97.13 }, details: { propertyType: "Residential", numBedrooms: 4, numBathrooms: 4, sqft: 4000 },
  images: ["a.jpg"], agents: [{ name: "Pat Lister", boardAgentId: "0123456" }], office: { brokerageName: "Other Realty" }, openHouse: [], ...extra,
});
const LISTINGS = [
  home("1", { openHouse: [oh("2026-12-12", "19:00", "22:00"), oh("2026-12-05", "19:00", "21:00", { status: "Deleted" }), oh("2026-12-12", "19:00", "22:00")] }),
  home("2", { openHouse: [oh("2026-12-13", "15:00", "17:00", { type: "Broker" })], agents: [{ name: "Troy George", boardAgentId: "0492946" }] }),
  home("3", { details: { propertyType: "Land" }, openHouse: [oh("2026-12-12", "19:00", "21:00")] }),
  home("4", { openHouse: [oh("2026-12-20", "19:00", "21:00")] }), // outside the dates
  home("5", { type: "Lease", listPrice: 4500, openHouse: [oh("2026-12-13", "23:30", "01:00", {}, "2026-12-14")] }), // ends past midnight UTC: an evening open house
];

const asked = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = new URL(String(url));
  if (u.hostname !== "api.repliers.io") return realFetch(url, init);
  asked.push(u.searchParams);
  if (u.searchParams.get("aggregates") === "address.city") return Response.json({ aggregates: { address: { city: { Southlake: 12, Keller: 4, Dallas: 300 } } }, listings: [] });
  if (u.searchParams.get("aggregates") === "address.neighborhood") return Response.json({ aggregates: { address: { neighborhood: { "Timarron Add": 3, "Carillon Parc": 2 } } }, listings: [] });
  return Response.json({ numPages: 1, listings: LISTINGS });
};

const f = await import("../netlify/lib/finder.mjs");
const { makeSession } = await import("../netlify/lib/shared.mjs");
const api = (await import("../netlify/functions/finder.mjs")).default;
const cookie = `oh_session=${makeSession({ email: "pat@synergyrealtors.com", name: "Pat Agent" })}`;
const get = (q, c = cookie) => api(new Request(`https://open-house.synergyrealtors.com${q}`, { headers: { cookie: c } }));
const NOW = new Date("2026-12-10T18:00:00Z");
const S = (q) => f.parseSearch(new URLSearchParams(q), "2026-12-10");

test("this weekend is Friday to Sunday, from today once Friday has come", () => {
  assert.deepEqual(f.thisWeekend("2026-12-10"), { from: "2026-12-11", to: "2026-12-13" }, "Thursday: the coming weekend");
  assert.deepEqual(f.thisWeekend("2026-12-12"), { from: "2026-12-12", to: "2026-12-13" }, "Saturday: today and Sunday");
  assert.deepEqual(f.thisWeekend("2026-12-13"), { from: "2026-12-13", to: "2026-12-13" }, "Sunday: just today");
  assert.deepEqual(f.thisWeekend("2026-12-14"), { from: "2026-12-18", to: "2026-12-20" }, "Monday: the next weekend");
});

test("a search needs a city, keeps its dates sensible and reads every filter", () => {
  assert.ok(S("").error);
  const s = S("city=Southlake|Grapevine&hood=Timarron Add&from=2026-12-01&to=2026-12-13&type=lease&oh=broker&time=morning|bogus&beds=3&minPrice=500000");
  assert.deepEqual(s.cities, ["Southlake", "Grapevine"]);
  assert.deepEqual(s.hoods, ["Timarron Add"]);
  assert.equal(s.from, "2026-12-10", "never before today");
  assert.equal(s.type, "lease"); assert.equal(s.oh, "broker"); assert.deepEqual(s.times, ["morning"]);
  assert.equal(s.beds, 3); assert.equal(s.minPrice, 500000); assert.equal(s.maxPrice, null);
  assert.ok(S("city=Southlake&from=2026-12-10&to=2027-02-01").error, "too long a range");
  const d = S("city=Southlake");
  assert.deepEqual([d.from, d.to, d.type, d.oh], ["2026-12-11", "2026-12-13", "sale", "both"], "defaults: this weekend, for sale, any open house");
});

test("the Repliers search asks for each city and neighborhood and the open house dates", () => {
  const q = f.repliersQuery(S("city=Southlake|Keller&hood=Timarron Add&type=both&baths=2&maxPrice=900000"));
  assert.deepEqual(q.getAll("city"), ["Southlake", "Keller"]);
  assert.deepEqual(q.getAll("neighborhood"), ["Timarron Add"]);
  assert.equal(q.get("type"), null, "both: no type filter");
  assert.equal(q.get("minOpenHouseDate"), "2026-12-11"); assert.equal(q.get("maxOpenHouseDate"), "2026-12-13");
  assert.equal(q.get("minBaths"), "2"); assert.equal(q.get("maxPrice"), "900000"); assert.equal(q.get("status"), "A");
});

test("open houses are in Central time; deleted, repeated and out-of-range ones are left out", () => {
  const s = S("city=Southlake&type=both");
  assert.deepEqual(f.sessions(LISTINGS[0], s, NOW), [{ iso: "2026-12-12", from: 13, to: 16, kind: "public" }]);
  assert.deepEqual(f.sessions(LISTINGS[1], s, NOW), [{ iso: "2026-12-13", from: 9, to: 11, kind: "broker" }]);
  assert.deepEqual(f.sessions(LISTINGS[4], s, NOW), [{ iso: "2026-12-13", from: 17.5, to: 19, kind: "public" }], "5:30 PM on Sunday, though it's Monday in UTC");
  assert.deepEqual(f.sessions(LISTINGS[3], s, NOW), []);
  assert.deepEqual(f.sessions(LISTINGS[1], S("city=Southlake&oh=public"), NOW), [], "public only");
  assert.deepEqual(f.sessions(LISTINGS[1], S("city=Southlake&time=afternoon"), NOW), [], "a 9 AM start isn't the afternoon");
  assert.deepEqual(f.sessions(LISTINGS[0], s, new Date("2026-12-12T22:30:00Z")), [], "over already");
});

test("GET /api/finder: homes with matching open houses, G&N listings marked, land left out", async () => {
  assert.equal((await get("/api/finder?city=Southlake", "")).status, 401);
  assert.equal((await get("/api/finder")).status, 400, "no city");
  const r = await get("/api/finder?city=Southlake&type=both");
  assert.equal(r.status, 200);
  const d = await r.json();
  // The handler reads today's date from the clock; these open houses are Dec 12 and 13, 2026.
  if (new Date() > new Date("2026-12-12T18:00:00Z")) return;
  assert.deepEqual(d.listings.map((l) => l.mls).sort(), ["1", "2", "5"], "land (3) and a home with no open house in the dates (4) are left out");
  assert.equal(d.listings.find((l) => l.mls === "2").gn, true, "Troy's listing is flagged");
  const one = d.listings.find((l) => l.mls === "1");
  assert.equal(one.gn, false); assert.equal(one.hood, "Timarron Add"); assert.equal(one.office, "Other Realty"); assert.equal(one.addr, "100 Main Street");
  assert.ok(d.days.length >= 1 && d.days.every((x) => x.iso >= d.search.from && x.iso <= d.search.to));
  assert.equal(d.listings.find((l) => l.mls === "5").lease, true);
});

test("a G&N open house names the Synergy agent hosting it and the secondary agent, from the approved request", () => {
  const listing = (mls, gn) => ({ mls, gn, sessions: [{ iso: "2026-12-12", from: 13, to: 16, kind: "public" }, { iso: "2026-12-13", from: 13, to: 15, kind: "public" }] });
  const req = (extra) => ({ status: "approved", mls: "2", iso: "2026-12-12", from: 13, to: 15, agent: { name: "Jane Host", email: "jane@synergyrealtors.com" }, ...extra });
  const [gn, other] = f.addHosts([listing("2", true), listing("9", false)], [
    req({ secondary: { name: "Sam Second", email: "sam@synergyrealtors.com" } }),
    req({ iso: "2026-12-13", status: "pending" }), // not approved yet
    req({ mls: "9" }), // not a G&N listing
  ]);
  assert.deepEqual(gn.sessions[0], { iso: "2026-12-12", from: 13, to: 16, kind: "public", host: "Jane Host", secondary: "Sam Second" }, "overlapping hours are enough");
  assert.equal(gn.sessions[1].host, undefined, "a request still waiting names nobody");
  assert.equal(other.sessions[0].host, undefined);
  assert.ok(!JSON.stringify(gn).includes("@"), "no emails");
  const solo = f.addHosts([listing("2", true)], [req({ from: 16, to: 18 }), req({ iso: "2026-12-13" })])[0];
  assert.equal(solo.sessions[0].host, undefined, "back-to-back hours don't overlap");
  assert.deepEqual([solo.sessions[1].host, solo.sessions[1].secondary], ["Jane Host", null]);
  const byHand = f.addHosts([{ ...listing("2", true), addr: "100 Main Street", zip: "76092" }], [req({ mls: "Habc1234567", listing: { addr: "100 Main St.", zip: "76092" } })])[0];
  assert.equal(byHand.sessions[0].host, "Jane Host", "a request on a team-added home is matched by address");
});

test("a listing the MLS feed maps to the wrong place is shown where it really is", async () => {
  const { normalize } = await import("../netlify/lib/listings.mjs");
  const murano = normalize({ ...home("21136267"), map: { latitude: 32.940124, longitude: -97.125841 } }); // 200 Miron Drive
  assert.deepEqual([murano.lat, murano.lng], [32.96428, -97.14955], "200 Murano Place, in Carillon Parc");
  assert.deepEqual([normalize(home("1")).lat, normalize(home("1")).lng], [32.94, -97.13], "every other listing keeps the feed's point");
});

test("GET /api/finder/options: priority cities first, then every city with an open house; neighborhoods for the cities picked", async () => {
  let d = await (await get("/api/finder/options")).json();
  assert.deepEqual(d.cities.slice(0, f.PRIORITY_CITIES.length).map((c) => c.name), f.PRIORITY_CITIES);
  assert.equal(d.cities.find((c) => c.name === "Southlake").n, 12);
  assert.equal(d.cities.find((c) => c.name === "Northlake").n, 0, "a priority city shows even with none");
  assert.deepEqual(d.cities.slice(f.PRIORITY_CITIES.length).map((c) => c.name), ["Dallas"], "Keller is a priority city, so it isn't listed again");
  assert.deepEqual(d.hoods, [], "no city picked, no neighborhoods");
  d = await (await get("/api/finder/options?city=Southlake")).json();
  assert.deepEqual(d.hoods.map((h) => h.name), ["Carillon Parc", "Timarron Add"]);
  const hoodAsk = asked.findLast((q) => q.get("aggregates") === "address.neighborhood");
  assert.deepEqual(hoodAsk.getAll("city"), ["Southlake"]);
  assert.equal(hoodAsk.get("listings"), "false");
});

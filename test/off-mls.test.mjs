import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";
import { offMarket, offState, OFF_DAYS } from "../netlify/lib/listings.mjs";
import { chicagoNow, addDays } from "../netlify/lib/time.mjs";

// Homes taken off the MLS (offMarket and offState in listings.mjs): they stay on the Listings page marked Off the
// MLS, agents don't see them unless the team publishes them anyway, and the team is warned about open houses there.

test("which MLS statuses count as off the market", () => {
  const at = { timestamps: { unavailableDate: "2026-12-07T00:00:00.000-00:00" } };
  // Repliers still called 510 Bandit Trail active (status "A") after the MLS took it off; standardStatus said so.
  assert.deepEqual(offMarket({ status: "A", standardStatus: "Canceled", ...at }), { since: "2026-12-07", status: "Canceled" });
  for (const s of ["Withdrawn", "Expired", "Hold"]) assert.equal(offMarket({ standardStatus: s, ...at }).status, s);
  for (const s of ["Active", "Active Under Contract", "Pending", "Closed", "Coming Soon", undefined]) assert.equal(offMarket({ standardStatus: s, ...at }), null, s);
  assert.equal(offMarket({ standardStatus: "Canceled", updatedOn: "2026-12-06T17:04:02.000-00:00" }).since, "2026-12-06"); // no unavailable date
});

test("off the MLS: what the MLS says, or the team's mark until the home is back", () => {
  const home = { n: { mls: "1" } }, today = "2026-12-07";
  const mlsOff = { ...home, off: { since: "2026-12-07", status: "Canceled" } };
  assert.deepEqual(offState(mlsOff, {}, today), { since: "2026-12-07", status: "Canceled", backOn: null });
  assert.equal(offState(mlsOff, { backOn: "2027-01-07" }, today).backOn, "2027-01-07");
  assert.equal(offState(mlsOff, { backOn: "2026-10-01" }, today).backOn, null, "a back-on date from an earlier time off");
  assert.equal(offState(home, {}, today), null);

  const marked = { offMarked: "2026-12-06" };
  assert.deepEqual(offState(home, marked, today), { marked: "2026-12-06", backOn: null });
  assert.deepEqual(offState(home, { ...marked, backOn: "2027-01-07" }, today), { marked: "2026-12-06", backOn: "2027-01-07" });
  assert.equal(offState(home, { ...marked, backOn: "2027-01-07" }, "2027-01-07"), null, "the mark ends on its back-on date");
  // The MLS took it off after the mark and it's active again: the mark has done its job.
  assert.equal(offState({ ...home, lastOff: "2026-12-07" }, marked, "2027-01-10"), null);
  assert.deepEqual(offState({ ...home, lastOff: "2025-08-22" }, marked, today), { marked: "2026-12-06", backOn: null }, "taken off in an earlier listing");
  assert.equal(offState({ n: { mls: "Habc", teamAdded: true } }, marked, today), null, "a home not on the MLS yet");
});

// ---- end to end, through the API handlers ----
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.REPLIERS_API_KEY = "repliers-key";
delete process.env.DOCUSEAL_API_KEY;
delete process.env.MLS_BOOKING_MODE;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-offmls-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const today = chicagoNow().date;
const listing = (mls, num, street, more = {}) => ({ mlsNumber: mls, listPrice: "1500000", status: "A", standardStatus: "Active", timestamps: {},
  address: { streetNumber: num, streetName: street, streetSuffix: "Drive", city: "Colleyville", zip: "76034" },
  details: { propertyType: "Residential", numBedrooms: 4, numBathrooms: 4, sqft: 4000 }, images: ["a.jpg"], openHouse: [], ...more });
const off = (date, status = "Canceled") => ({ standardStatus: status, timestamps: { unavailableDate: `${date}T00:00:00.000-00:00` } });
// The MLS took Bandit off today but Repliers still calls it active, and its full record even says standardStatus
// "Active": only the field asked for on its own says "Canceled" (as on Dec 7 2026). Molly left 20 days ago. Pine is
// sold and the lot isn't a home, so neither shows. The built-in Rockingham home left the MLS long ago, so it isn't
// added back.
const ACTIVE = [listing("21000001", "1704", "Overlook"), listing("21417547", "510", "Bandit", { ...off(today), standardStatus: "Active" })];
const STATUSES = [{ mlsNumber: "21000001", standardStatus: "Active" }, { mlsNumber: "21417547", standardStatus: "Canceled" }];
const RECENT = [listing("21281941", "1613", "Molly", { status: "U", ...off(addDays(today, -20)) }),
  listing("21000009", "9", "Pine", { status: "U", ...off(addDays(today, -5), "Closed") }),
  listing("21000008", "8", "Lot", { status: "U", ...off(addDays(today, -5)), details: { propertyType: "Land" } })];
const seen = { minUnavailableDate: null };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = new URL(String(url)), p = u.searchParams;
  if (u.hostname === "localhost") return realFetch(url, init); // the Blobs server
  if (u.hostname !== "api.repliers.io") throw new Error(`no network in tests: ${u.hostname}`);
  if (p.get("sortBy") === "updatedOnDesc") return Response.json({ listings: [] });
  if (p.get("status") === "U" && p.getAll("mlsNumber").length) return Response.json({ listings: [{ mlsNumber: "21372196", status: "U" }] });
  if (p.get("status") === "U") { seen.minUnavailableDate = p.get("minUnavailableDate"); return Response.json({ numPages: 1, listings: RECENT }); }
  if (p.get("fields") === "mlsNumber,standardStatus") return Response.json({ numPages: 1, listings: STATUSES });
  return Response.json({ numPages: 1, listings: ACTIVE });
};

const { makeSession } = await import("../netlify/lib/shared.mjs");
const { saveRequest, newId } = await import("../netlify/lib/requests.mjs");
const { currentHomes } = await import("../netlify/lib/listings.mjs");
const { currentWeek } = await import("../netlify/lib/settings.mjs");
const fn = async (name) => (await import(`../netlify/functions/${name}.mjs`)).default;
const [inventoryApi, listingsApi, teamRequestsApi, respondApi, newRequestApi] =
  await Promise.all(["inventory-listings", "listings", "team-requests", "respond", "team-new-request"].map(fn));
const BOSS = `oh_session=${makeSession({ email: "boss@synergyrealtors.com", name: "Boss Person" })}`;
const PAT = `oh_session=${makeSession({ email: "pat@synergyrealtors.com", name: "Pat Agent" })}`;
const call = async (handler, method, url, cookie, body) => {
  const res = await handler(new Request(`https://open-house.synergyrealtors.com${url}`, {
    method, headers: { cookie, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) }));
  assert.equal(res.status, 200, `${method} ${url}`);
  return res.json();
};
const ALL_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const save = (mls, b) => call(inventoryApi, "PUT", "/api/inventory/listings", BOSS, { mls, days: ALL_DAYS, ...b });
const team = async () => Object.fromEntries((await call(inventoryApi, "GET", "/api/inventory/listings?fresh=1", BOSS)).listings.map((l) => [l.mls, l]));
const portal = async () => Object.fromEntries((await call(listingsApi, "GET", "/api/listings", PAT)).listings.map((l) => [l.mls, l]));

test("the Listings page keeps homes the MLS took off, after the ones on the market", async () => {
  const d = await call(inventoryApi, "GET", "/api/inventory/listings?fresh=1", BOSS);
  const byMls = Object.fromEntries(d.listings.map((l) => [l.mls, l]));
  assert.equal(seen.minUnavailableDate, addDays(today, -OFF_DAYS), `homes off the MLS in the last ${OFF_DAYS} days`);
  assert.deepEqual(byMls["21417547"].offMls, { since: today, status: "Canceled", backOn: null });
  assert.equal(byMls["21281941"].offMls.since, addDays(today, -20));
  assert.equal(byMls["21000001"].offMls, null);
  assert.ok(!byMls["21000009"] && !byMls["21000008"], "sold homes and land stay off the page");
  assert.ok(!byMls["21372196"], "a built-in home that left the MLS long ago isn't shown as active");
  assert.ok(byMls["21297798"], "other built-in homes still are");
  const firstOff = d.listings.findIndex((l) => l.offMls);
  assert.ok(d.listings.slice(firstOff).every((l) => l.offMls), "homes off the MLS come last");
  assert.ok(!d.mlsChoices.some((c) => c.mls === "21417547"), "a team-added home isn't linked to one");
  // The Feedback tab's Active filter counts only homes on the market.
  const cur = await currentHomes(await currentWeek());
  assert.ok(cur.mls.has("21000001") && !cur.mls.has("21417547") && !cur.mls.has("21281941"));
});

test("agents see a published home that's off the MLS only after the team publishes it anyway", async () => {
  await save("21417547", { offered: true });
  assert.equal((await team())["21417547"].offMlsOk, false);
  assert.ok(!(await portal())["21417547"], "published, but hidden while it's off the MLS");

  await save("21417547", { offered: true, offMlsOk: true });
  assert.equal((await team())["21417547"].offMlsOk, true);
  const shown = (await portal())["21417547"];
  assert.equal(shown.offMls, true, "agents see it tagged Not on the MLS");

  // Unpublishing clears it: publishing again asks again.
  await save("21417547", { offered: false });
  await save("21417547", { offered: true });
  assert.ok(!(await portal())["21417547"]);
  await save("21417547", { offered: false });
});

test("the team marks a home off the MLS ahead of time, with the date it's expected back", async () => {
  await save("21000001", { offered: true });
  assert.ok((await portal())["21000001"]);

  await save("21000001", { offered: true, offMarked: true, backOn: addDays(today, 31) });
  assert.deepEqual((await team())["21000001"].offMls, { marked: today, backOn: addDays(today, 31) });
  assert.ok(!(await portal())["21000001"], "agents stop seeing it");
  await save("21000001", { offered: true, offMarked: true }); // other changes keep the mark's date and the back-on date
  assert.deepEqual((await team())["21000001"].offMls, { marked: today, backOn: addDays(today, 31) });

  // The mark ends on its back-on date, and the home is back for agents.
  await save("21000001", { offered: true, backOn: today });
  assert.equal((await team())["21000001"].offMls, null);
  assert.ok((await portal())["21000001"]);
  // Marking it again starts fresh: the back-on date that passed isn't kept.
  await save("21000001", { offered: true, offMarked: false });
  await save("21000001", { offered: true, offMarked: true });
  assert.deepEqual((await team())["21000001"].offMls, { marked: today, backOn: null });

  await save("21000001", { offered: true, offMarked: false, backOn: "" });
  assert.equal((await team())["21000001"].offMls, null);
  assert.ok((await portal())["21000001"]);
});

test("Requests, a request's page and Add a request flag open houses at homes off the MLS", async () => {
  const req = (mls, iso, status = "approved") => ({ id: newId(), mls, iso, from: 13, to: 15, status, createdAt: Date.now(),
    agent: { name: "Pat Agent", email: "pat@synergyrealtors.com" }, listing: { mls, addr: `${mls} Drive`, city: "Colleyville", zip: "76034" } });
  const ahead = req("21417547", addDays(today, 3)), past = req("21417547", addDays(today, -3)), onMarket = req("21000001", addDays(today, 3));
  const waiting = req("21417547", addDays(today, 4), "pending"), declined = req("21417547", addDays(today, 4), "declined");
  await Promise.all([ahead, past, onMarket, waiting, declined].map(saveRequest));

  const flags = Object.fromEntries((await call(teamRequestsApi, "GET", "/api/team/requests", BOSS)).requests.map((r) => [r.id, r.offMls]));
  assert.deepEqual([flags[ahead.id], flags[waiting.id], flags[past.id], flags[onMarket.id], flags[declined.id]], [true, true, false, false, false]);

  assert.deepEqual((await call(respondApi, "GET", `/api/respond?id=${waiting.id}`, BOSS)).offMls, { since: today, status: "Canceled", backOn: null });
  assert.equal((await call(respondApi, "GET", `/api/respond?id=${onMarket.id}`, BOSS)).offMls, null);
  assert.equal((await call(respondApi, "GET", `/api/respond?id=${past.id}`, BOSS)).offMls, null, "only while the open house is ahead");

  const homes = Object.fromEntries((await call(newRequestApi, "GET", "/api/team/new-request", BOSS)).homes.map((h) => [h.mls, h]));
  assert.equal(homes["21417547"].offMls.status, "Canceled");
  assert.equal(homes["21000001"].offMls, null);
});

test("an admin archives a home: it leaves the Listings page and the portal until it's restored", async () => {
  await save("21000001", { offered: true, priority: true, instr: ["Lock the back gate."] });
  assert.ok((await portal())["21000001"]);

  assert.equal((await save("21000001", { archived: true })).archived, today);
  let d = await call(inventoryApi, "GET", "/api/inventory/listings", BOSS);
  assert.ok(!d.listings.some((l) => l.mls === "21000001"), "off the list of listings");
  assert.deepEqual(d.archived.map((l) => [l.mls, l.archived, l.offered]), [["21000001", today, false]], "admins find it under Archived, unpublished");
  assert.ok(!(await portal())["21000001"], "agents don't see it");
  await save("21000001", { offered: true }); // an archived home can't be published
  assert.ok(!(await portal())["21000001"]);

  await save("21000001", { archived: false });
  d = await call(inventoryApi, "GET", "/api/inventory/listings", BOSS);
  const back = d.listings.find((l) => l.mls === "21000001");
  assert.deepEqual([back.archived, back.offered, back.priority, back.instr], [null, false, true, ["Lock the back gate."]], "restored unpublished, settings kept");
  assert.deepEqual(d.archived, []);
});

test("only admins archive, and only they are sent the archived homes", async () => {
  process.env.TEAM_EMAILS = "tess@synergyrealtors.com";
  const TESS = `oh_session=${makeSession({ email: "tess@synergyrealtors.com", name: "Tess Team" })}`;
  const put = (body) => inventoryApi(new Request("https://open-house.synergyrealtors.com/api/inventory/listings", { method: "PUT",
    headers: { cookie: TESS, "content-type": "application/json", origin: "https://open-house.synergyrealtors.com" }, body: JSON.stringify(body) }));
  assert.equal((await put({ mls: "21000001", archived: true })).status, 403);
  assert.equal((await put({ mls: "21000001", priority: false })).status, 200, "other changes are still theirs to make");

  await save("21000001", { archived: true });
  const d = await call(inventoryApi, "GET", "/api/inventory/listings", TESS);
  assert.ok(!d.listings.some((l) => l.mls === "21000001") && d.archived === undefined);
  await save("21000001", { archived: false });
  process.env.TEAM_EMAILS = "";
});

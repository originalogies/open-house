import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// Team actions on an open house through POST /api/manage, against a local Blobs server and stand-ins for
// Repliers (the MLS feed) and Resend.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.RESEND_API_KEY = "resend-key";
process.env.REPLIERS_API_KEY = "repliers-key";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-manage-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const { makeSession } = await import("../netlify/lib/shared.mjs");
const { getRequest, saveRequest } = await import("../netlify/lib/requests.mjs");
const { chicagoNow, addDays, chicagoToUtc } = await import("../netlify/lib/time.mjs");
const manage = (await import("../netlify/functions/manage.mjs")).default;

const day = addDays(chicagoNow().date, 7);
const at = (h) => chicagoToUtc(day, h).toISOString();
// On the MLS: the open house the team entered by hand, with the right hours (10:30 AM to 12:30 PM).
const MLS = [{ mlsNumber: "21000001", details: { propertyType: "Single Family Residence" }, openHouse: [{ startTime: at(10.5), endTime: at(12.5), status: "Active" }] }];
let emails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "em" }); }
  if (/\/listings\?/.test(String(url))) return Response.json({ listings: MLS, numPages: 1 });
  return realFetch(url, init);
};

const ORIGIN = "http://localhost:8888";
const team = { cookie: `oh_session=${makeSession({ email: "boss@synergyrealtors.com", name: "Kelly Boss" })}`, origin: ORIGIN };
const post = (body) => manage(new Request(`${ORIGIN}/api/manage`, { method: "POST", headers: { ...team, "content-type": "application/json" }, body: JSON.stringify(body) }));
const listing = { mls: "21000001", addr: "1 Elm St", city: "Southlake", zip: "76092", price: 500000, img: "x.jpg" };
let n = 0;
const make = async (over = {}) => {
  const r = { id: String(++n).padStart(32, "0"), mls: listing.mls, day: "sat", iso: day, from: 9, to: 11, listing,
    agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" }, status: "approved", createdAt: 1, decidedAt: 2, decidedByName: "Kelly",
    mlsMethod: "manual", sync: { current: { iso: day, from: 9, to: 11, type: "Public" }, state: "manual" }, ...over };
  await saveRequest(r);
  return r;
};

test("typed in at the wrong hours but entered on the MLS by hand at the right ones: the team can fix the hours here", async () => {
  const r = await make(); emails = [];
  // Hours that cut into the MLS entry are still someone else's as far as the check knows.
  const wrong = await post({ id: r.id, action: "change", iso: day, from: 10, to: 12 });
  assert.equal(wrong.status, 409);
  assert.match((await wrong.json()).message, /overlaps an open house already on the MLS \(10:30 AM to 12:30 PM\)/);
  // The MLS entry's own hours are this open house.
  const res = await post({ id: r.id, action: "change", iso: day, from: 10.5, to: 12.5 });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = await getRequest(r.id);
  assert.deepEqual([saved.from, saved.to], [10.5, 12.5]);
  assert.equal(saved.sync.state, "manual");
  assert.deepEqual([saved.sync.current.from, saved.sync.current.to], [10.5, 12.5]);
  assert.equal(emails.length, 1);
  assert.match(emails[0].subject, /10:30 AM to 12:30 PM/);
});

test("Send now refuses an open house that isn't scheduled with the AI agent", async () => {
  const r = await make({ iso: addDays(day, 1), from: 14, to: 16, sync: { current: null, state: "manual" } });
  const res = await post({ id: r.id, action: "start" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "nothing_to_start");
});

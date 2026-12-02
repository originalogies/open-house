import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// The team adds, changes or takes off the secondary agent from a request's page (POST /api/manage "secondary",
// setSecondary in actions.mjs). Against a local Blobs server and a stand-in Resend.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.RESEND_API_KEY = "resend-key";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-secondary-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

let emails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "em" }); }
  return realFetch(url, init);
};

const { makeSession } = await import("../netlify/lib/shared.mjs");
const { getRequest, saveRequest } = await import("../netlify/lib/requests.mjs");
const { listEvents } = await import("../netlify/lib/mls.mjs");
const { chicagoNow, addDays } = await import("../netlify/lib/time.mjs");
const manage = (await import("../netlify/functions/manage.mjs")).default;
const respond = (await import("../netlify/functions/respond.mjs")).default;

const ORIGIN = "http://localhost:8888";
const team = { cookie: `oh_session=${makeSession({ email: "boss@synergyrealtors.com", name: "Kelly Boss" })}`, origin: ORIGIN };
const agentOnly = { cookie: `oh_session=${makeSession({ email: "pat@synergyrealtors.com", name: "Pat Lee" })}`, origin: ORIGIN };
const post = (headers, body) => manage(new Request(`${ORIGIN}/api/manage`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) }));
const setSec = (id, secondary, headers = team) => post(headers, { id, action: "secondary", secondary });

const listing = { mls: "21000001", addr: "1 Elm St", city: "Southlake", zip: "76092", price: 500000, img: "x.jpg" };
let n = 0;
const make = async (over = {}) => {
  const r = { id: String(++n).padStart(32, "0"), mls: listing.mls, day: "sat", iso: addDays(chicagoNow().date, 7), from: 13.5, to: 15.5, listing,
    agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" }, status: "approved", createdAt: 1, decidedAt: 2, decidedByName: "Kelly",
    mlsMethod: "manual", sync: { current: null, state: "manual" }, ...over };
  await saveRequest(r);
  return r;
};
const sam = { email: "sam@synergyrealtors.com", name: "Sam Cruz" }, robin = { email: "robin@synergyrealtors.com", name: "Robin Fox" };
const icsOf = (m) => Buffer.from(m.attachments[0].content, "base64").toString().replace(/\r\n /g, "");
const notes = async (id) => (await listEvents(id)).filter((e) => e.type === "secondary").map((e) => e.note);

test("adding a secondary agent to an approved open house sends them the confirmation and tells the host", async () => {
  const r = await make(); emails = [];
  const res = await setSec(r.id, sam);
  assert.equal(res.status, 200);
  const saved = await getRequest(r.id);
  assert.deepEqual(saved.secondary, sam);
  assert.equal(saved.seq, 1); // the calendar event's guests changed
  assert.equal(emails.length, 2);
  const [confirm, host] = emails;
  assert.deepEqual(confirm.to, ["sam@synergyrealtors.com"]); // the confirmation, to them alone
  assert.match(confirm.subject, /^Confirmed: open house at 1 Elm St/);
  assert.match(icsOf(confirm), /ATTENDEE;[^\r\n]*CN="Sam Cruz":mailto:sam@synergyrealtors\.com/);
  assert.deepEqual(host.to, ["pat@synergyrealtors.com", "team@georgeandnoonan.com"]);
  assert.match(host.subject, /^Secondary agent added:/);
  assert.match(host.html, /added Sam Cruz as the secondary agent on your open house/);
  assert.deepEqual(await notes(r.id), ["Sam Cruz added"]);
});

test("putting someone else in their place takes the old one off their calendar", async () => {
  const r = await make({ secondary: sam }); emails = [];
  assert.equal((await setSec(r.id, robin)).status, 200);
  assert.deepEqual((await getRequest(r.id)).secondary, robin);
  assert.deepEqual(emails.map((m) => [].concat(m.to)[0]), ["robin@synergyrealtors.com", "sam@synergyrealtors.com", "pat@synergyrealtors.com"]);
  const off = emails[1];
  assert.match(off.subject, /^Update: you're off the open house at 1 Elm St/);
  assert.match(off.html, /took you off the open house .* as the secondary agent\. Pat Lee is still hosting it/);
  assert.match(icsOf(off), /METHOD:CANCEL/);
  assert.match(icsOf(off), /CN="Sam Cruz":mailto:sam@synergyrealtors\.com/);
  assert.match(emails[2].html, /changed the secondary agent from Sam Cruz to Robin Fox/);
  assert.deepEqual(await notes(r.id), ["Sam Cruz replaced by Robin Fox"]);
});

test("correcting the name emails nobody; taking them off emails them and the host", async () => {
  const r = await make({ secondary: sam }); emails = [];
  assert.equal((await setSec(r.id, { email: "SAM@synergyrealtors.com", name: "Samuel Cruz" })).status, 200);
  assert.deepEqual((await getRequest(r.id)).secondary, { email: "sam@synergyrealtors.com", name: "Samuel Cruz" });
  assert.equal(emails.length, 0);
  assert.equal((await setSec(r.id, null)).status, 200);
  const saved = await getRequest(r.id);
  assert.equal(saved.secondary, undefined);
  assert.deepEqual(emails.map((m) => [].concat(m.to)[0]), ["sam@synergyrealtors.com", "pat@synergyrealtors.com"]);
  assert.match(emails[1].subject, /^Secondary agent removed:/);
  assert.match(emails[1].html, /took Samuel Cruz off as the secondary agent/);
  assert.doesNotMatch(icsOf(emails[1]), /Samuel Cruz/); // the host's invite no longer lists them
  assert.deepEqual(await notes(r.id), ["Name corrected to Samuel Cruz", "Samuel Cruz taken off"]);
});

test("before approval, after it ends, or with emails off, it's only recorded", async () => {
  const pending = await make({ status: "pending", decidedAt: null, decidedByName: null });
  const ended = await make({ iso: addDays(chicagoNow().date, -3) });
  const quiet = await make({ sendEmails: false });
  emails = [];
  for (const r of [pending, ended, quiet]) assert.equal((await setSec(r.id, sam)).status, 200);
  assert.equal(emails.length, 0);
  assert.deepEqual((await getRequest(pending.id)).secondary, sam);
  assert.deepEqual(await notes(pending.id), ["Sam Cruz added"]);
  assert.deepEqual(await notes(ended.id), ["Sam Cruz added. Nobody was emailed: the open house has ended"]);
  assert.deepEqual(await notes(quiet.id), ["Sam Cruz added. Nobody was emailed: email confirmations are off"]);
});

test("the host can't be their own secondary agent; cancelled ones and agents can't change it", async () => {
  const r = await make();
  const self = await setSec(r.id, { email: "Pat@synergyrealtors.com", name: "Pat Lee" });
  assert.equal(self.status, 400);
  assert.match((await self.json()).message, /can't be the agent hosting/);
  assert.equal((await setSec(r.id, { email: "nobody", name: "X" })).status, 400);
  const cancelled = await make({ status: "cancelled" });
  assert.equal((await setSec(cancelled.id, sam)).status, 409);
  assert.equal((await setSec(r.id, sam, agentOnly)).status, 403);
  assert.equal((await getRequest(r.id)).secondary, undefined);
});

test("the request page gets the secondary agent, what saving emails, and the agents to pick from", async () => {
  const r = await make({ secondary: sam });
  const get = (q) => respond(new Request(`${ORIGIN}/api/respond?id=${r.id}${q}`, { headers: team }));
  const d = await (await get("")).json();
  assert.deepEqual(d.secondaryAgent, sam);
  assert.equal(d.secondaryEmails, "now");
  const { agents } = await (await get("&agents=1")).json();
  assert.ok(agents.some((a) => a.email === "sam@synergyrealtors.com"));
  assert.ok(!agents.some((a) => a.email === "pat@synergyrealtors.com")); // not the host
});

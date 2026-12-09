import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// The team puts another agent in as host from a request's page (POST /api/manage "host", setHost in actions.mjs).
// Against a local Blobs server and a stand-in Resend.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.RESEND_API_KEY = "resend-key";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-host-"));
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
const { saveRoster } = await import("../netlify/lib/texts.mjs");
const { chicagoNow, addDays } = await import("../netlify/lib/time.mjs");
const manage = (await import("../netlify/functions/manage.mjs")).default;
const respond = (await import("../netlify/functions/respond.mjs")).default;

const ORIGIN = "http://localhost:8888";
const team = { cookie: `oh_session=${makeSession({ email: "boss@synergyrealtors.com", name: "Kelly Boss" })}`, origin: ORIGIN };
const agentOnly = { cookie: `oh_session=${makeSession({ email: "pat@synergyrealtors.com", name: "Pat Lee" })}`, origin: ORIGIN };
const post = (headers, body) => manage(new Request(`${ORIGIN}/api/manage`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) }));
const setHost = (id, agent, opts = {}, headers = team) => post(headers, { id, action: "host", agent, ...opts });

const listing = { mls: "21000001", addr: "1 Elm St", city: "Southlake", zip: "76092", price: 500000, img: "x.jpg" };
let n = 0;
// Each open house on its own day, so one doesn't overlap another unless a test means it to.
const make = async (over = {}) => {
  const r = { id: String(++n).padStart(32, "0"), mls: listing.mls, day: "sat", iso: addDays(chicagoNow().date, 7 + n), from: 13.5, to: 15.5, listing,
    agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" }, phone: "(817) 555-0101", status: "approved", createdAt: n, decidedAt: 2, decidedByName: "Kelly",
    mlsMethod: "manual", sync: { current: null, state: "manual" }, ...over };
  await saveRequest(r);
  return r;
};
const pat = { email: "pat@synergyrealtors.com", name: "Pat Lee" };
const sam = { email: "sam@synergyrealtors.com", name: "Sam Cruz" }, robin = { email: "robin@synergyrealtors.com", name: "Robin Fox" };
const icsOf = (m) => Buffer.from(m.attachments[0].content, "base64").toString().replace(/\r\n /g, "");
const notes = async (id) => (await listEvents(id)).filter((e) => e.type === "host").map((e) => e.note);
const firstTo = (m) => [].concat(m.to)[0];

test("putting another agent in on an approved open house: confirmation to them, a note to the one who was hosting, the rest told", async () => {
  await make({ agent: sam, phone: "(817) 555-0199", iso: addDays(chicagoNow().date, 40) }); // Sam's own request carries his phone
  const r = await make({ secondary: robin }); emails = [];
  const res = await setHost(r.id, sam, { note: "Pat asked to step away." });
  assert.equal(res.status, 200);
  const saved = await getRequest(r.id);
  assert.deepEqual(saved.agent, sam);
  assert.deepEqual(saved.secondary, robin);
  assert.equal(saved.phone, "(817) 555-0199");
  assert.equal(saved.seq, 1); // the calendar event's guests changed
  assert.deepEqual(emails.map(firstTo), ["sam@synergyrealtors.com", "pat@synergyrealtors.com", "robin@synergyrealtors.com"]);
  const [confirm, former, rest] = emails;
  assert.deepEqual(confirm.to, ["sam@synergyrealtors.com"]); // the confirmation, to them alone
  assert.match(confirm.subject, /^Confirmed: open house at 1 Elm St/);
  assert.match(icsOf(confirm), /ATTENDEE;[^\r\n]*CN="Sam Cruz":mailto:sam@synergyrealtors\.com/);
  assert.doesNotMatch(icsOf(confirm), /pat@synergyrealtors\.com/);
  assert.equal(former.to, "pat@synergyrealtors.com");
  assert.match(former.subject, /^Update: Sam Cruz is now hosting the open house at 1 Elm St/);
  assert.match(former.html, /Hi Pat,.*moved your open house at 1 Elm St, Southlake on .* to Sam Cruz, who is hosting it now/s);
  assert.match(former.html, /Kelly Boss wrote:<\/b><br>Pat asked to step away\./);
  assert.match(icsOf(former), /METHOD:CANCEL/);
  assert.match(icsOf(former), /CN="Pat Lee":mailto:pat@synergyrealtors\.com/);
  assert.deepEqual(rest.to, ["robin@synergyrealtors.com", "team@georgeandnoonan.com"]);
  assert.match(rest.subject, /^Hosting agent changed: open house at 1 Elm St/);
  assert.match(rest.html, /Hi Robin,.*from Pat Lee to Sam Cruz\. You're still the secondary agent\. Sam has been sent the confirmation/s);
  assert.deepEqual(await notes(r.id), ["Pat Lee replaced by Sam Cruz. Sam Cruz was emailed the confirmation. Pat Lee was told. Note: Pat asked to step away."]);
  const d = await (await respond(new Request(`${ORIGIN}/api/respond?id=${r.id}`, { headers: team }))).json();
  assert.deepEqual(d.hostAgent, sam);
});

test("each email can be left off; the team is told either way", async () => {
  const quietOld = await make(), quietNew = await make();
  emails = [];
  assert.equal((await setHost(quietOld.id, sam, { emailFormer: false })).status, 200);
  assert.deepEqual(emails.map(firstTo), ["sam@synergyrealtors.com", "team@georgeandnoonan.com"]);
  assert.deepEqual(await notes(quietOld.id), ["Pat Lee replaced by Sam Cruz. Sam Cruz was emailed the confirmation. Pat Lee wasn't emailed"]);
  emails = [];
  assert.equal((await setHost(quietNew.id, sam, { emailNew: false, emailFormer: false })).status, 200);
  assert.deepEqual(emails.map(firstTo), ["team@georgeandnoonan.com"]);
  assert.doesNotMatch(emails[0].html, /has been sent the confirmation/);
  assert.match(icsOf(emails[0]), /CN="Sam Cruz":mailto:sam@synergyrealtors\.com/);
});

test("picking the secondary agent swaps the two", async () => {
  const r = await make({ secondary: sam }); emails = [];
  assert.equal((await setHost(r.id, sam)).status, 200);
  const saved = await getRequest(r.id);
  assert.deepEqual(saved.agent, sam);
  assert.deepEqual(saved.secondary, pat);
  assert.deepEqual(emails.map(firstTo), ["sam@synergyrealtors.com", "pat@synergyrealtors.com", "team@georgeandnoonan.com"]);
  const former = emails[1];
  assert.match(former.html, /made Sam Cruz the hosting agent on your open house .* You're still on it as the secondary agent/s);
  assert.doesNotMatch(icsOf(former), /METHOD:CANCEL/); // still on it, so the event stays on their calendar
  assert.match(icsOf(former), /CN="Pat Lee":mailto:pat@synergyrealtors\.com/);
  assert.deepEqual(emails[2].to, ["team@georgeandnoonan.com"]); // Pat has their own email
  assert.match(emails[2].html, /from Pat Lee to Sam Cruz\. Pat Lee stays on as the secondary agent/);
  assert.deepEqual(await notes(r.id), ["Pat Lee replaced by Sam Cruz. Pat Lee is now the secondary agent. Sam Cruz was emailed the confirmation. Pat Lee was told"]);
});

test("before approval only the note to the agent who was hosting goes, and it closes their cancellation request", async () => {
  const r = await make({ status: "pending", decidedAt: null, decidedByName: null, cancelRequest: { at: 1, by: pat.email, byName: pat.name, reason: "Sick" } });
  emails = [];
  assert.equal((await setHost(r.id, sam, { note: "Feel better!" })).status, 200);
  const saved = await getRequest(r.id);
  assert.equal(saved.cancelRequest.outcome, "moved");
  assert.equal(saved.seq, undefined);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, "pat@synergyrealtors.com");
  assert.match(emails[0].subject, /^Update on your open house request: 1 Elm St/);
  assert.match(emails[0].html, /moved your open house request for 1 Elm St, Southlake on .* to Sam Cruz\. No action is needed/);
  assert.match(emails[0].html, /Feel better!/);
  assert.equal(emails[0].attachments, undefined);
  assert.deepEqual(await notes(r.id), ["Pat Lee replaced by Sam Cruz. Pat Lee's cancellation request is closed. Sam Cruz gets the confirmation once it's approved. Pat Lee was told. Note: Feel better!"]);
});

test("after it ends, or with emails off, it's only recorded; a corrected name emails nobody", async () => {
  const ended = await make({ iso: addDays(chicagoNow().date, -3) });
  const quiet = await make({ sendEmails: false });
  const typo = await make();
  emails = [];
  for (const r of [ended, quiet]) assert.equal((await setHost(r.id, sam)).status, 200);
  assert.equal((await setHost(typo.id, { email: "PAT@synergyrealtors.com", name: "Patricia Lee" })).status, 200);
  assert.equal(emails.length, 0);
  assert.deepEqual((await getRequest(ended.id)).agent, sam);
  assert.deepEqual(await notes(ended.id), ["Pat Lee replaced by Sam Cruz. Nobody was emailed: the open house has ended"]);
  assert.deepEqual(await notes(quiet.id), ["Pat Lee replaced by Sam Cruz. Nobody was emailed: email confirmations are off"]);
  assert.deepEqual((await getRequest(typo.id)).agent, { email: "pat@synergyrealtors.com", name: "Patricia Lee" });
  assert.deepEqual(await notes(typo.id), ["Name corrected to Patricia Lee"]);
});

test("the new host's phone comes from the roster when their requests have none; a clash that day is pointed out", async () => {
  await saveRoster({ agents: [{ name: "Robin Fox", phone: "+18175550142", emails: ["robin@synergyrealtors.com"], type: "agent" }] });
  const r = await make();
  await make({ agent: robin, phone: "", iso: r.iso, mls: "21000002", listing: { ...listing, mls: "21000002", addr: "9 Oak Ln" }, from: 14, to: 16 });
  const res = await setHost(r.id, robin);
  assert.equal(res.status, 200);
  assert.match((await res.json()).message, /Robin Fox is also on the open house at 9 Oak Ln, 2:00 PM to 4:00 PM/);
  assert.equal((await getRequest(r.id)).phone, "(817) 555-0142");
});

test("a name and email are needed; cancelled ones and agents can't change it", async () => {
  const r = await make();
  assert.equal((await setHost(r.id, { email: "nobody", name: "X" })).status, 400);
  assert.equal((await setHost(r.id, { email: "sam@synergyrealtors.com", name: "" })).status, 400);
  const cancelled = await make({ status: "cancelled" });
  assert.equal((await setHost(cancelled.id, sam)).status, 409);
  assert.equal((await setHost(r.id, sam, {}, agentOnly)).status, 403);
  assert.deepEqual((await getRequest(r.id)).agent, pat);
});

test("the request page says which emails changing the host can send", async () => {
  const get = async (r) => (await (await respond(new Request(`${ORIGIN}/api/respond?id=${r.id}`, { headers: team }))).json()).hostEmails;
  assert.equal(await get(await make()), "now");
  assert.equal(await get(await make({ status: "pending" })), "pending");
  assert.equal(await get(await make({ iso: addDays(chicagoNow().date, -2) })), "ended");
  assert.equal(await get(await make({ sendEmails: false })), "off");
});

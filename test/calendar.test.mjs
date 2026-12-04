import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// Approved open houses on the team's Google calendar with the agents as guests (gcal.mjs): approving, changing the
// time, changing the secondary agent and cancelling, through the real endpoints, against a local Blobs server and
// stand-ins for Google (sign-in and Calendar), Repliers and Resend.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
process.env.RESEND_API_KEY = "resend-key";
process.env.REPLIERS_API_KEY = "repliers-key";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { type: "service_account", client_email: "open-house@gn-portal.iam.gserviceaccount.com", client_id: "111222333444555666777", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
process.env.GOOGLE_CALENDAR_KEY = JSON.stringify(SA);

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-calendar-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const CAL = "c_0bdd009737b7995c9e77d70c961cb0b741ab40e4dbd1df4a6adc1df5123b8c6d@group.calendar.google.com";
// Stand-in Google: checks the signed sign-in the way Google does, then keeps the calendar's events in memory.
const g = { events: new Map(), calls: [], down: false, tokenError: null, tokens: 0 };
let nextEvent = 0;
async function google(url, init) {
  if (url.href === "https://oauth2.googleapis.com/token") {
    if (g.tokenError) return Response.json({ error: g.tokenError, error_description: "Client is unauthorized to retrieve access tokens using this method" }, { status: 401 });
    const [h, p, sig] = new URLSearchParams(init.body).get("assertion").split(".");
    assert.ok(crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, "base64url")), "signed with the service account's key");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    assert.deepEqual([claims.iss, claims.sub, claims.scope], [SA.client_email, "admin@synergyrealtors.com", "https://www.googleapis.com/auth/calendar.events"]);
    g.tokens++;
    return Response.json({ access_token: "ya29.test", expires_in: 3600, token_type: "Bearer" });
  }
  const m = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
  assert.ok(m, `unexpected Google call ${url}`);
  assert.equal(decodeURIComponent(m[1]), CAL);
  assert.equal(init.headers.authorization, "Bearer ya29.test");
  const id = m[2] && decodeURIComponent(m[2]), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
  g.calls.push({ method, id, sendUpdates: url.searchParams.get("sendUpdates"), body });
  if (g.down) return Response.json({ error: { code: 503, message: "Backend Error" } }, { status: 503 });
  const ev = id && g.events.get(id);
  if (method === "GET" && !id) {
    const uid = url.searchParams.get("iCalUID");
    return Response.json({ summary: "G&N Open Houses", accessRole: "owner", items: uid ? [...g.events.values()].filter((e) => e.iCalUID === uid) : [] });
  }
  if (method === "GET") return ev ? Response.json(ev) : Response.json({ error: { message: "Not Found" } }, { status: 404 });
  if (method === "POST") {
    const made = { ...body, id: `ev${++nextEvent}` };
    g.events.set(made.id, made);
    return Response.json(made);
  }
  if (method === "PUT") {
    if (!ev) return Response.json({ error: { message: "Not Found" } }, { status: 404 });
    g.events.set(id, { ...body, id, iCalUID: ev.iCalUID });
    return Response.json(g.events.get(id));
  }
  if (method === "DELETE") {
    if (!ev || ev.status === "cancelled") return Response.json({ error: { message: "Resource has been deleted" } }, { status: 410 });
    ev.status = "cancelled";
    return new Response(null, { status: 204 });
  }
  throw new Error(`unexpected ${method}`);
}

let emails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.href === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "em" }); }
  if (/googleapis\.com$/.test(u.hostname)) return google(u, init);
  if (/\/listings\?/.test(u.href)) return Response.json({ listings: [], numPages: 1 });
  return realFetch(url, init);
};

const { makeSession } = await import("../netlify/lib/shared.mjs");
const { getRequest, saveRequest } = await import("../netlify/lib/requests.mjs");
const { listEvents } = await import("../netlify/lib/mls.mjs");
const { chicagoNow, addDays, chicagoToUtc } = await import("../netlify/lib/time.mjs");
const { syncCalendar } = await import("../netlify/lib/gcal.mjs");
const manage = (await import("../netlify/functions/manage.mjs")).default;
const respond = (await import("../netlify/functions/respond.mjs")).default;
const adminCalendar = (await import("../netlify/functions/admin-calendar.mjs")).default;
const { emailPreviews } = await import("../netlify/lib/email-previews.mjs");

const ORIGIN = "http://localhost:8888";
const team = { cookie: `oh_session=${makeSession({ email: "boss@synergyrealtors.com", name: "Kelly Boss" })}`, origin: ORIGIN };
const call = (fn, url, body) => fn(new Request(`${ORIGIN}${url}`, { method: "POST", headers: { ...team, "content-type": "application/json" }, body: JSON.stringify(body) }));
const approve = (id) => call(respond, "/api/respond", { id, action: "approve", method: "manual", mlsEntered: true });
const act = (body) => call(manage, "/api/manage", body);

const day = addDays(chicagoNow().date, 7);
const listing = { mls: "21000001", addr: "1 Elm St", city: "Southlake", zip: "76092", price: 500000, img: "x.jpg" };
const sam = { email: "sam@synergyrealtors.com", name: "Sam Cruz" };
let n = 0;
const make = async (over = {}) => {
  const mls = String(21000000 + ++n); // a home of its own, so its hours are free
  const r = { id: n.toString(16).padStart(32, "a"), mls, day: "sat", iso: day, from: 13, to: 15.5, listing: { ...listing, mls }, phone: "(817) 555-0100",
    agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" }, status: "pending", createdAt: 1, ...over };
  await saveRequest(r);
  return r;
};
const fresh = () => { emails = []; g.calls = []; g.down = false; g.tokenError = null; };
const writes = () => g.calls.filter((c) => c.method !== "GET");
const history = async (id) => (await listEvents(id)).filter((e) => e.type.startsWith("calendar")).map((e) => [e.type, e.note]);

test("approving puts the open house on G&N Open Houses with the agents as guests, and the email carries no calendar file", async () => {
  const r = await make({ secondary: sam }); fresh();
  assert.equal((await approve(r.id)).status, 200);
  const [add] = writes();
  assert.equal(add.method, "POST");
  assert.equal(add.sendUpdates, "all"); // Google emails the agents the invitation
  assert.equal(add.body.iCalUID, `${r.id}@open-house.synergyrealtors.com`); // the same UID the calendar files carry
  assert.equal(add.body.summary, "Open house: 1 Elm St, Southlake (Pat & Sam)");
  assert.equal(add.body.location, "1 Elm St, Southlake, TX 76092");
  assert.equal(add.body.start.dateTime, chicagoToUtc(day, 13).toISOString());
  assert.equal(add.body.end.dateTime, chicagoToUtc(day, 15.5).toISOString());
  assert.deepEqual(add.body.attendees, [{ email: "pat@synergyrealtors.com", displayName: "Pat Lee" }, { email: "sam@synergyrealtors.com", displayName: "Sam Cruz" }]);
  assert.match(add.body.description, /Hosting agent: Pat Lee, \(817\) 555-0100\nSecondary agent: Sam Cruz\nMLS# 21000001/);
  assert.doesNotMatch(add.body.description, /lockbox|code/i); // no access details on a shared calendar
  assert.deepEqual((await getRequest(r.id)).calendar, { calendarId: CAL, eventId: "ev1" });

  assert.equal(emails.length, 1);
  const [confirmed] = emails;
  assert.match(confirmed.subject, /^Confirmed:/);
  assert.equal(confirmed.attachments, undefined);
  assert.doesNotMatch(confirmed.html, /Add to calendar|open-house\.ics/);
  assert.match(confirmed.html, /Google Calendar sends you an invitation to it as well, from G&amp;N Open Houses\./);
  assert.deepEqual(await history(r.id), [["calendar", "Added to G&N Open Houses. Google invited Pat Lee and Sam Cruz"]]);
});

test("changing the time moves the same event, and the Updated email says Google moved it", async () => {
  const r = await make(); await approve(r.id); fresh();
  const res = await act({ id: r.id, action: "change", iso: day, from: 10, to: 12 });
  assert.equal(res.status, 200, await res.clone().text());
  const [put] = writes();
  assert.deepEqual([put.method, put.id, put.sendUpdates], ["PUT", (await getRequest(r.id)).calendar.eventId, "all"]);
  assert.equal(put.body.start.dateTime, chicagoToUtc(day, 10).toISOString());
  assert.equal(writes().length, 1); // updated in place, not added again
  const [updated] = emails;
  assert.match(updated.subject, /^Updated:/);
  assert.equal(updated.attachments, undefined);
  assert.match(updated.html, /Google Calendar has moved the event on your calendar\./);
});

test("adding a secondary agent adds them as a guest; taking them off removes them", async () => {
  const r = await make(); await approve(r.id); fresh();
  assert.equal((await act({ id: r.id, action: "secondary", secondary: sam })).status, 200);
  let [put] = writes();
  assert.equal(put.method, "PUT");
  assert.deepEqual(put.body.attendees.map((a) => a.email), ["pat@synergyrealtors.com", "sam@synergyrealtors.com"]);
  assert.equal(put.body.summary, "Open house: 1 Elm St, Southlake (Pat & Sam)");
  assert.deepEqual(emails.map((m) => [m.subject.split(":")[0], m.attachments]), [["Confirmed", undefined], ["Secondary agent added", undefined]]);

  fresh();
  assert.equal((await act({ id: r.id, action: "secondary", secondary: null })).status, 200);
  [put] = writes();
  assert.deepEqual(put.body.attendees.map((a) => a.email), ["pat@synergyrealtors.com"]);
  const removed = emails.find((m) => m.to === "sam@synergyrealtors.com");
  assert.equal(removed.attachments, undefined);
  assert.match(removed.html, /Google Calendar has taken it off your calendar\./);
});

test("cancelling deletes the event and Google tells the guests", async () => {
  const r = await make(); await approve(r.id); fresh();
  assert.equal((await act({ id: r.id, action: "cancel" })).status, 200);
  const [del] = writes();
  assert.deepEqual([del.method, del.sendUpdates], ["DELETE", "all"]);
  assert.equal(g.events.get(del.id).status, "cancelled");
  const [cancelled] = emails;
  assert.match(cancelled.subject, /^Cancelled:/);
  assert.equal(cancelled.attachments, undefined);
  assert.match(cancelled.html, /Google Calendar has taken it off your calendar\./);
  assert.deepEqual((await history(r.id)).at(-1), ["calendar", "Removed from G&N Open Houses. Google let the guests know"]);
});

test("with email confirmations off, it still goes on the calendar but Google emails nobody", async () => {
  const r = await make({ sendEmails: false }); fresh();
  assert.equal((await approve(r.id)).status, 200);
  const [add] = writes();
  assert.deepEqual([add.method, add.sendUpdates], ["POST", "none"]);
  assert.equal(emails.length, 0);
  assert.deepEqual(await history(r.id), [["calendar", "Added to G&N Open Houses. Nobody was emailed"]]);
});

test("an event the portal didn't save the id of is found by its calendar UID, not added twice", async () => {
  const r = await make(); await approve(r.id);
  const saved = await getRequest(r.id); delete saved.calendar; await saveRequest(saved);
  fresh();
  await act({ id: r.id, action: "change", iso: day, from: 9, to: 11 });
  assert.deepEqual(writes().map((c) => c.method), ["PUT"]);
});

test("when Google turns a change down, the email carries the calendar file, the team is alerted and the history says why", async () => {
  const r = await make(); fresh(); g.down = true;
  assert.equal((await approve(r.id)).status, 200); // the approval itself goes through
  const confirmed = emails.find((m) => /^Confirmed:/.test(m.subject));
  assert.deepEqual(confirmed.attachments.map((a) => a.filename), ["open-house.ics"]);
  assert.match(confirmed.html, /Add to calendar/);
  const alert = emails.find((m) => /^Action needed: calendar not updated for 1 Elm St, Southlake$/.test(m.subject));
  assert.ok(alert, "the team is alerted");
  assert.deepEqual(alert.to, ["team@georgeandnoonan.com"]);
  assert.match(alert.html, /Google Calendar couldn&#x27;t find the event \(Backend Error\)/);
  assert.match(alert.html, /Put it on G&amp;N Open Houses by hand/);
  assert.deepEqual(await history(r.id), [["calendar_failed", "Google Calendar couldn't find the event (Backend Error)"]]);
});

test("before domain-wide delegation is set up, the alert says what to do in the Google Admin console", async () => {
  const r = await make({ from: 16, to: 17 }); fresh(); g.tokenError = "unauthorized_client";
  process.env.GOOGLE_CALENDAR_KEY = JSON.stringify({ ...SA, client_email: "new-key@gn-portal.iam.gserviceaccount.com" }); // not signed in yet
  try { await approve(r.id); }
  finally { process.env.GOOGLE_CALENDAR_KEY = JSON.stringify(SA); }
  const [[type, note]] = await history(r.id);
  assert.equal(type, "calendar_failed");
  assert.match(note, /Domain-wide delegation, add client ID 111222333444555666777 with the scope https:\/\/www\.googleapis\.com\/auth\/calendar\.events/);
});

test("an open house that has already ended is left alone", async () => {
  fresh();
  const r = { id: "f".repeat(32), iso: addDays(chicagoNow().date, -2), from: 13, to: 15, status: "approved", listing, agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" } };
  assert.equal(await syncCalendar(r), null);
  assert.equal(g.calls.length, 0);
});

test("Settings > Calendar shows the setup and checks the connection without changing anything", async () => {
  const get = await adminCalendar(new Request(`${ORIGIN}/api/admin/calendar`, { headers: team }));
  assert.deepEqual(await get.json(), { on: true, keyValid: true, calendar: "G&N Open Houses", actingAs: "admin@synergyrealtors.com", scope: "https://www.googleapis.com/auth/calendar.events", serviceAccount: SA.client_email, clientId: SA.client_id });
  fresh();
  const check = await call(adminCalendar, "/api/admin/calendar", { action: "check" });
  assert.deepEqual(await check.json(), { ok: true, name: "G&N Open Houses", access: "owner" });
  assert.equal(writes().length, 0);
  const agent = { cookie: `oh_session=${makeSession({ email: "pat@synergyrealtors.com", name: "Pat Lee" })}`, origin: ORIGIN };
  assert.equal((await adminCalendar(new Request(`${ORIGIN}/api/admin/calendar`, { headers: agent }))).status, 403);
});

test("Settings > Emails shows the emails as they go with the calendar on: no calendar file", async () => {
  const { emails } = await emailPreviews("Kelly Boss");
  const by = Object.fromEntries(emails.map((e) => [e.key, e]));
  for (const k of ["confirmed", "updated", "cancelled", "secondary-changed", "secondary-removed"]) assert.deepEqual(by[k].attachments, [], k);
  assert.match(by.confirmed.html, /Google Calendar sends you an invitation/);
});

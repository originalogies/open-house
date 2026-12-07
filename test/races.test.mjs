import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// Background jobs that save a request must not save an old copy over a change made while they worked (reminders.mjs,
// sync.mjs), and the team can't approve an open house that has already started (actions.mjs). Against a local Blobs
// server, with a stand-in Resend and AI agent webhook that change the request mid-call, as an agent or the team would.
process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.RESEND_API_KEY = "resend-key";
process.env.MLS_BOOKING_MODE = "dry_run";
process.env.GROKBOT_WEBHOOK_URL = "https://bot.test/hook";
process.env.MLS_WEBHOOK_SECRET = "y".repeat(40);
delete process.env.QUO_API_KEY;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-races-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

// Whatever should happen while an email or the webhook call is out: set per test.
let duringEmail = null, duringWebhook = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === "https://api.resend.com/emails") { await duringEmail?.(); return Response.json({ id: "em" }); }
  if (u === "https://bot.test/hook") { await duringWebhook?.(JSON.parse(init.body).items[0]); return Response.json({ runUuid: "run1" }); }
  return realFetch(url, init);
};

const { saveRequest, getRequest } = await import("../netlify/lib/requests.mjs");
const { applyResult, clearInflight } = await import("../netlify/lib/mls.mjs");
const { approveRequest } = await import("../netlify/lib/actions.mjs");
const { runSync } = await import("../netlify/lib/sync.mjs");
const { rosterMatch } = await import("../netlify/lib/texts.mjs");
const { chicagoNow, addDays } = await import("../netlify/lib/time.mjs");
const reminders = (await import("../netlify/functions/reminders.mjs")).default;

const { date: today } = chicagoNow();
const listing = { mls: "21372196", addr: "6900 Rockingham Court", city: "Colleyville", zip: "76034", price: 1, img: "x.jpg" };
let n = 0;
const req = (o = {}) => ({ id: (++n).toString(16).padStart(32, "0"), mls: listing.mls, day: "sat", iso: addDays(today, 9), from: 13, to: 15,
  listing, status: "approved", agent: { name: "Dana Sample", email: "dana@synergyrealtors.com" }, createdAt: 1, reminderSent: false, ...o });
const team = { email: "boss@synergyrealtors.com", name: "Boss Person" };
beforeEach(async () => { duringEmail = null; duringWebhook = null; await clearInflight(); });

test("feedback an agent sends while the feedback email is going out is kept", async () => {
  const r = req({ iso: addDays(today, -1) });
  await saveRequest(r);
  duringEmail = async () => { const x = await getRequest(r.id); x.feedback = { at: Date.now(), liked: "The kitchen" }; await saveRequest(x); };
  await reminders();
  const saved = await getRequest(r.id);
  assert.equal(saved.feedback?.liked, "The kitchen");
  assert.ok(saved.feedbackAskedAt, "the ask is still recorded");
});

test("a pending request expires once its start has passed, not only at the cutoff", async () => {
  const started = req({ status: "pending", iso: today, from: 0, to: 1 }), ahead = req({ status: "pending" });
  await saveRequest(started); await saveRequest(ahead);
  await reminders();
  assert.equal((await getRequest(started.id)).status, "expired");
  assert.equal((await getRequest(ahead.id)).status, "pending");
});

test("an open house that has started can't be approved", async () => {
  const started = req({ status: "pending", iso: today, from: 0, to: 1 });
  const out = await approveRequest(started, team, { method: "manual", mlsEntered: true }, { all: [] });
  assert.equal(out.status, 409);
  assert.equal(out.body.error, "passed");
  // One the AI agent was approving can be finished by hand only until it ends.
  const ended = req({ status: "pending", iso: addDays(today, -1), approving: { at: 1, by: team.email, byName: team.name } });
  assert.equal((await approveRequest(ended, team, { method: "manual", mlsEntered: true }, { all: [] })).body.error, "passed");
});

test("a callback that lands while the webhook call is out isn't saved over", async () => {
  const r = req();
  await saveRequest(r);
  duringWebhook = async (job) => { const x = await getRequest(r.id); applyResult(x, { job_id: job.job_id, result: "dry_run" }); await saveRequest(x); };
  await runSync();
  const saved = await getRequest(r.id);
  assert.equal(saved.sync.job.done, true);
  assert.equal(saved.sync.state, "dry_run_ok");
  assert.equal(saved.sync.job.runId, "run1");
});

test("a cancel made while the webhook call is out isn't undone", async () => {
  const r = req();
  await saveRequest(r);
  duringWebhook = async () => { const x = await getRequest(r.id); x.status = "cancelled"; await saveRequest(x); };
  await runSync();
  assert.equal((await getRequest(r.id)).status, "cancelled");
});

test("a roster entry without emails doesn't stop others matching", () => {
  const roster = { agents: [{ name: "No Email" }, { name: "Dana Sample", emails: ["Dana@SynergyRealtors.com "] }] };
  assert.equal(rosterMatch(roster, { email: "dana@synergyrealtors.com" })?.name, "Dana Sample");
  assert.equal(rosterMatch(roster, { email: "" }), null);
});

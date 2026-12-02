import test from "node:test";
import assert from "node:assert/strict";

process.env.MLS_WEBHOOK_SECRET = "s".repeat(40);
const { nextAction, needsDispatch, buildPayload, applyResult, sign, verify, verifyCallbackToken, desiredFor } = await import("../netlify/lib/mls.mjs");
const { checkChange, checkCancel, checkCancelRequest, openCancelRequest } = await import("../netlify/lib/changes.mjs");
const { ics } = await import("../netlify/lib/email.mjs");

const NOW = Date.parse("2026-10-21T13:00:00Z"); // Wed Oct 21, 8 AM Central
const listing = { mls: "21413668", addr: "1704 Overlook Drive", city: "Grapevine", zip: "76051" };
const req = (o = {}) => ({ id: "a".repeat(32), mls: "21413668", iso: "2026-10-24", day: "sat", from: 13, to: 16, status: "approved",
  listing, agent: { email: "agent@synergyrealtors.com", name: "Pat Agent" }, decidedBy: "team@georgeandnoonan.com", decidedAt: NOW, ...o });
const onMls = (r) => ({ ...r, sync: { current: desiredFor(r), state: "synced" } });

test("desired state -> action", () => {
  assert.equal(nextAction(req()), "add");                                       // approved, not on MLS
  assert.equal(nextAction(onMls(req())), null);                                 // matches
  assert.equal(nextAction({ ...onMls(req()), from: 14 }), "update");            // team moved it
  assert.equal(nextAction({ ...onMls(req()), status: "cancelled" }), "cancel"); // cancelled after booking
  assert.equal(nextAction(req({ status: "cancelled" })), null);                 // cancelled before the bot ran: nothing to do
  assert.equal(nextAction(req({ status: "pending" })), null);
});

test("dispatch rules", () => {
  assert.equal(needsDispatch(req(), NOW, "off"), null);                         // automation off
  const d = needsDispatch(req(), NOW, "live");
  assert.equal(d.action, "add");
  // in flight: don't send twice
  assert.equal(needsDispatch(req({ sync: { job: { key: d.key, done: false } } }), NOW, "live"), null);
  // failed: waits for Retry
  assert.equal(needsDispatch(req({ sync: { state: "failed", job: { key: d.key, done: true } } }), NOW, "live"), null);
  // a dry run that passed is re-sent once the mode is switched to live
  const dry = needsDispatch(req(), NOW, "dry_run");
  assert.ok(needsDispatch(req({ sync: { state: "dry_run_ok", job: { key: dry.key, done: true } } }), NOW, "live"));
  // delivery backoff
  assert.equal(needsDispatch(req({ sync: { delivery: { key: d.key, attempts: 1, nextTryAt: NOW + 60000 } } }), NOW, "live"), null);
  // past open houses are left alone
  assert.equal(needsDispatch(req({ iso: "2026-10-17" }), NOW, "live"), null);
  // the team chose to enter this one by hand: never sent, even when it's changed or cancelled later
  assert.equal(needsDispatch(req({ mlsMethod: "manual" }), NOW, "live"), null);
  assert.equal(needsDispatch({ ...onMls(req({ mlsMethod: "manual" })), from: 14 }, NOW, "live"), null);
  assert.equal(needsDispatch(req({ mlsMethod: "agent" }), NOW, "live").action, "add");
});

test("entered by hand or by the AI agent", async () => {
  const { byHand, agentReady } = await import("../netlify/lib/mls.mjs");
  const env = { ...process.env };
  try {
    delete process.env.MLS_BOOKING_MODE; process.env.GROKBOT_WEBHOOK_URL = "https://bot.example/hook";
    assert.equal(agentReady(), false);                                            // automation off
    assert.equal(byHand(req({ mlsMethod: "agent" })), true);                      // off means everything is by hand
    process.env.MLS_BOOKING_MODE = "live";
    assert.equal(agentReady(), true);
    assert.equal(byHand(req({ mlsMethod: "manual" })), true);
    assert.equal(byHand(req({ mlsMethod: "agent" })), false);
    assert.equal(byHand(req()), false);                                           // approved before the choice existed: the bot, as before
    process.env.MLS_WEBHOOK_SECRET = "short";
    assert.equal(agentReady(), false);                                            // no usable secret for callback tokens
    process.env.MLS_WEBHOOK_SECRET = "s".repeat(40); delete process.env.GROKBOT_WEBHOOK_URL;
    assert.equal(agentReady(), false);                                            // no bot to send to
  } finally { process.env = env; }
});

test("jobs go to Grokbot's Cursor webhook as { items: [job] } with its token", async () => {
  const { postWebhook } = await import("../netlify/lib/mls.mjs");
  const env = { ...process.env }, realFetch = globalThis.fetch;
  const job = { request_id: "a".repeat(32), job_id: "job_1", action: "add" };
  let sent;
  const answer = (status, body) => { globalThis.fetch = async (url, init) => { sent = { url, ...init }; return new Response(body, { status }); }; };
  try {
    process.env.GROKBOT_WEBHOOK_URL = "https://api2.cursor.sh/automations/webhook/test"; process.env.GROKBOT_WEBHOOK_TOKEN = "crsr_test";
    answer(200, '{"success":true,"runUuid":"run-1"}');
    assert.deepEqual(await postWebhook(job, NOW), { runId: "run-1" });
    assert.deepEqual(JSON.parse(sent.body), { items: [job] });
    assert.equal(sent.headers.authorization, "Bearer crsr_test");
    assert.ok(verify(sent.headers["x-oh-timestamp"], sent.headers["x-oh-signature"], sent.body, NOW)); // signed over what was sent
    process.env.GROKBOT_WEBHOOK_TOKEN = " Bearer crsr_test\n"; answer(200, '{"success":true}');     // Cursor's whole header pasted into Netlify
    await postWebhook(job, NOW);
    assert.equal(sent.headers.authorization, "Bearer crsr_test");
    process.env.GROKBOT_WEBHOOK_TOKEN = "crsr_test";
    answer(200, '{"success":false}');
    await assert.rejects(postWebhook(job, NOW), /refused/);                         // Cursor took the call but not the job: retried
    answer(401, "unauthorized");
    await assert.rejects(postWebhook(job, NOW), /webhook 401/);
    delete process.env.GROKBOT_WEBHOOK_TOKEN; answer(202, "");
    assert.deepEqual(await postWebhook(job, NOW), { runId: null });                 // any other receiver: no token, no run ID
    assert.equal(sent.headers.authorization, undefined);
  } finally { process.env = env; globalThis.fetch = realFetch; }
});

test("webhook payload", () => {
  const r = { ...onMls(req()), from: 14, to: 17 };
  const p = buildPayload(r, needsDispatch(r, NOW, "live"), "job_1", { dryRun: false, site: "https://open-house.synergyrealtors.com" });
  assert.equal(p.action, "update");
  assert.deepEqual([p.date, p.start, p.end, p.type], ["2026-10-24", "14:00", "17:00", "Public"]);
  assert.deepEqual([p.original_date, p.original_start, p.original_end], ["2026-10-24", "13:00", "16:00"]);
  assert.deepEqual([p.start_time, p.end_time, p.original_start_time, p.original_end_time], ["2:00 PM", "5:00 PM", "1:00 PM", "4:00 PM"]);
  assert.equal(p.mls_number, "21413668");
  assert.equal(p.address, "1704 Overlook Drive, Grapevine, TX 76051");
  assert.equal(p.callback_url, "https://open-house.synergyrealtors.com/api/mls/callback");
  assert.ok(!("access" in p) && !JSON.stringify(p).includes("lockbox"));
  const c = { ...onMls(req()), status: "cancelled" };
  const pc = buildPayload(c, needsDispatch(c, NOW, "live"), "job_2");
  assert.deepEqual([pc.action, pc.remove_method, pc.start, pc.original_start], ["cancel", "cancel", "13:00", "13:00"]);
  assert.equal(pc.callback_url, "https://open-house.synergyrealtors.com/api/mls/callback");      // no site recorded: production
  // Half hours: moved to 1:30 to 3:30 PM.
  const h = { ...onMls(req()), from: 13.5, to: 15.5 };
  const ph = buildPayload(h, needsDispatch(h, NOW, "live"), "job_3");
  assert.deepEqual([ph.start, ph.end, ph.start_time, ph.end_time, ph.original_start], ["13:30", "15:30", "1:30 PM", "3:30 PM", "13:00"]);
  const local = req({ site: "http://localhost:8888" });
  assert.equal(buildPayload(local, needsDispatch(local, NOW, "live"), "job_3").callback_url, "http://localhost:8888/api/mls/callback");
});

test("approving with the AI agent: approved only once it's on the MLS", async () => {
  const { holdsSlot } = await import("../netlify/lib/requests.mjs");
  const approving = () => req({ status: "pending", mlsMethod: "agent", decidedBy: undefined, decidedAt: undefined,
    approving: { at: NOW, by: "team@georgeandnoonan.com", byName: "Team Member" } });
  const a = approving();
  assert.ok(holdsSlot(a) && !holdsSlot(req({ status: "pending" })));           // the time is held while it's being approved
  assert.deepEqual(desiredFor(a), { iso: "2026-10-24", from: 13, to: 16, type: "Public" });
  assert.equal(desiredFor(req({ status: "pending" })), null);
  const d = needsDispatch(a, NOW, "live");
  assert.equal(d.action, "add");
  const sendJob = (r, id) => { r.sync = { state: "booking", job: { id, key: d.key, from: d.from, to: d.to, done: false } }; };

  sendJob(a, "job_a");                                                          // on the MLS: approved now, by whoever approved it
  assert.deepEqual(applyResult(a, { job_id: "job_a", result: "booked" }, NOW + 5), { state: "synced", approved: true });
  assert.deepEqual([a.status, a.decidedByName, a.decidedAt, a.approving], ["approved", "Team Member", NOW + 5, undefined]);
  assert.equal(nextAction(a), null);

  for (const result of ["dry_run", "failed", "needs_login"]) {                  // nothing submitted, or it couldn't: still waiting
    const b = approving(); sendJob(b, "job_b");
    const out = applyResult(b, { job_id: "job_b", result });
    assert.equal(out.approved, undefined);
    assert.equal(b.status, "pending");
    assert.ok(b.approving);
  }
});

test("bot results update the MLS state", () => {
  const r = req(); const d = needsDispatch(r, NOW, "live");
  r.sync = { state: "booking", job: { id: "job_1", key: d.key, from: d.from, to: d.to, done: false } };
  assert.ok(applyResult(r, { job_id: "job_other", result: "booked" }).ignored);   // stale job
  assert.equal(applyResult(r, { job_id: "job_1", result: "booked" }).state, "synced");
  assert.deepEqual(r.sync.current, { iso: "2026-10-24", from: 13, to: 16, type: "Public" });
  assert.ok(applyResult(r, { job_id: "job_1", result: "booked" }).ignored);       // repeated callback
  assert.equal(nextAction(r), null);

  const c = { ...r, status: "cancelled" }; const dc = needsDispatch(c, NOW, "live");
  c.sync = { ...c.sync, job: { id: "job_2", key: dc.key, from: dc.from, to: dc.to, done: false } };
  applyResult(c, { job_id: "job_2", result: "cancelled" });
  assert.equal(c.sync.current, null);

  const f = req(); f.sync = { job: { id: "job_3", key: "k", to: desiredFor(f), done: false } };
  assert.equal(applyResult(f, { job_id: "job_3", result: "needs_login", message: "Sign-in needed" }).state, "needs_login");
  assert.equal(f.sync.current, undefined);
});

test("webhook signatures", () => {
  const body = '{"a":1}', ts = String(Math.floor(NOW / 1000));
  assert.ok(verify(ts, sign(ts, body), body, NOW));
  assert.ok(!verify(ts, sign(ts, body), '{"a":2}', NOW));                       // tampered body
  assert.ok(!verify(ts, sign(ts, body), body, NOW + 6 * 60000));                // replayed after 5 minutes
  assert.ok(!verify(ts, "nope", body, NOW));
});

test("callback tokens prove a result without the bot holding the secret", () => {
  const p = buildPayload(req(), needsDispatch(req(), NOW, "live"), "job_1");
  assert.match(p.callback_token, /^[a-f0-9]{64}$/);
  assert.ok(verifyCallbackToken("job_1", p.callback_token));
  assert.ok(!verifyCallbackToken("job_2", p.callback_token));                     // only fits its own job
  assert.ok(!verifyCallbackToken("job_1", p.callback_token.replace(/^./, (c) => (c === "a" ? "b" : "a"))));
  assert.ok(!verifyCallbackToken("job_1", "") && !verifyCallbackToken("job_1", "x".repeat(64)) && !verifyCallbackToken("", p.callback_token));
  const env = { ...process.env };
  try { process.env.MLS_WEBHOOK_SECRET = "t".repeat(40); assert.ok(!verifyCallbackToken("job_1", p.callback_token)); } // a new secret retires old tokens
  finally { process.env = env; }
});

test("team change rules", () => {
  const r = req();
  assert.equal(checkChange(r, { iso: "2026-10-25", from: 14, to: 16 }, [r], NOW), null);
  assert.equal(checkChange(r, { iso: "2026-10-26", from: 14, to: 16 }, [r], NOW), null); // any day of the week (a Monday)
  assert.match(checkChange(r, { iso: "2026-10-25", from: 8, to: 10 }, [r], NOW), /9:00 AM and 7:00 PM/);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 16, to: 14 }, [r], NOW), /9:00 AM and 7:00 PM/);
  assert.match(checkChange(r, { iso: "2026-10-24", from: 13, to: 16 }, [r], NOW), /same time/);
  assert.match(checkChange(r, { iso: "2026-10-17", from: 13, to: 16 }, [r], NOW), /already passed/);
  const other = req({ id: "b".repeat(32), iso: "2026-10-25", from: 15, to: 17 });
  assert.match(checkChange(r, { iso: "2026-10-25", from: 14, to: 16 }, [r, other], NOW), /Another approved/);
  assert.match(checkChange(req({ status: "pending" }), { iso: "2026-10-25", from: 14, to: 16 }, [], NOW), /Only approved/);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 14, to: 16 }, [r], Date.parse("2026-10-24T18:30:00Z")), /already started/);
  // Half hours are fine; anything else between them isn't.
  assert.equal(checkChange(r, { iso: "2026-10-25", from: 13.5, to: 16.5 }, [r], NOW), null);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 13.25, to: 16 }, [r], NOW), /on the hour or half hour/);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 14.5, to: 16 }, [r, req({ id: "c".repeat(32), iso: "2026-10-25", from: 12, to: 15 })], NOW), /Another approved/);
});

test("team change rules: open houses already on the MLS", () => {
  const r = req(), to = { iso: "2026-10-25", from: 10.5, to: 12.5 };
  const mls = [{ iso: "2026-10-24", from: 13, to: 16 }, { iso: "2026-10-25", from: 10.5, to: 12.5 }];
  assert.equal(checkChange(r, { iso: "2026-10-24", from: 14, to: 17 }, [r], NOW, [mls[0]]), null); // its own entry, being moved
  assert.match(checkChange(r, to, [r], NOW, mls), /overlaps an open house already on the MLS \(10:30 AM to 12:30 PM\)/);
  // Entered on the MLS by hand with the right hours and typed in wrong here: moving it to the MLS's hours is fine.
  const byHand = { enteredByHand: true };
  assert.equal(checkChange(r, to, [r], NOW, [mls[1]], byHand), null);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 10, to: 12 }, [r], NOW, [mls[1]], byHand), /already on the MLS/); // other hours: someone else's
  // The AI agent placed it: its own entry is the one it recorded, not whatever sits at the new hours.
  assert.match(checkChange(onMls(r), to, [r], NOW, mls), /already on the MLS/);
});

const agent = { email: "agent@synergyrealtors.com", name: "Pat Agent", team: false }, stranger = { email: "x@synergyrealtors.com", team: false }, team = { email: "t@georgeandnoonan.com", team: true };

test("cancel rules: only the team cancels", () => {
  assert.equal(checkCancel(req(), team, NOW), null);
  assert.equal(checkCancel(req({ status: "pending" }), team, NOW), null);
  assert.match(checkCancel(req(), agent, NOW), /Only the George & Noonan team/);   // agents ask instead
  assert.match(checkCancel(req({ status: "declined" }), team, NOW), /already declined/);
  assert.equal(checkCancel(req(), team, Date.parse("2026-10-24T17:00:00Z")), null);   // Saturday noon, still before 1 PM start
  assert.match(checkCancel(req(), team, Date.parse("2026-10-24T18:30:00Z")), /already started/);
});

test("agents ask the team to cancel their own requests", () => {
  assert.equal(checkCancelRequest(req(), agent, NOW), null);                     // own approved open house
  assert.equal(checkCancelRequest(req({ status: "pending" }), agent, NOW), null); // own pending request
  assert.match(checkCancelRequest(req(), stranger, NOW), /your own/);
  assert.match(checkCancelRequest(req({ status: "cancelled" }), agent, NOW), /already cancelled/);
  assert.match(checkCancelRequest(req(), agent, Date.parse("2026-10-24T18:30:00Z")), /already started/);
  const asked = req({ cancelRequest: { at: NOW, by: agent.email } });
  assert.ok(openCancelRequest(asked));
  assert.match(checkCancelRequest(asked, agent, NOW), /already asked/);            // one open request at a time
  const kept = req({ cancelRequest: { at: NOW, by: agent.email, outcome: "kept" } });
  assert.ok(!openCancelRequest(kept));
  assert.equal(checkCancelRequest(kept, agent, NOW), null);                      // can ask again after the team kept it
});

test("calendar invites update and cancel the same event", () => {
  const up = ics(req({ seq: 1 }));
  assert.match(up, /METHOD:PUBLISH/); assert.match(up, /SEQUENCE:1/); assert.match(up, /UID:a{32}@/);
  const cx = ics(req({ seq: 2, status: "cancelled" }));
  assert.match(cx, /METHOD:CANCEL/); assert.match(cx, /STATUS:CANCELLED/); assert.match(cx, /UID:a{32}@/);
});

test("the George & Noonan team is on every calendar invite, and long lines fold", () => {
  for (const cal of [ics(req()), ics(req({ status: "cancelled" }))]) {
    const lines = cal.replace(/\r\n /g, "").split("\r\n"); // unfolded
    assert.ok(lines.some((l) => /^ORGANIZER;CN="George & Noonan Team":mailto:team@georgeandnoonan\.com$/.test(l)));
    assert.ok(lines.some((l) => /^ATTENDEE;.*:mailto:team@georgeandnoonan\.com$/.test(l)));
    assert.ok(lines.some((l) => new RegExp(`^ATTENDEE;.*:mailto:${req().agent.email.replace(/\./g, "\\.")}$`).test(l)));
    assert.ok(cal.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  }
});

test("every home's instructions end with texting the team", async () => {
  const { agentInstructions, publicListing } = await import("../netlify/lib/listings.mjs");
  assert.deepEqual(agentInstructions(["Use Supra to access."]), ["Use Supra to access.", "Please text the George & Noonan Team once you enter the home and when you leave."]);
  assert.equal(publicListing({ instr: [] }).instr.length, 1);
});

const { openHouseEntries } = await import("../netlify/lib/listings.mjs");

test("team changes are checked against open houses already on the MLS", () => {
  const r = { ...req(), sync: { current: { iso: "2026-10-24", from: 13, to: 16, type: "Public" } } };
  // Repliers sends UTC; 19:00Z on Oct 25 is 2 PM Central.
  const ext = openHouseEntries({ openHouse: [
    { startTime: "2026-10-24T18:00:00.000-00:00", endTime: "2026-10-24T21:00:00.000-00:00", status: "Active" },   // this request's own entry
    { startTime: "2026-10-25T19:00:00.000-00:00", endTime: "2026-10-25T21:00:00.000-00:00", status: "Active" },   // entered outside the portal
    { startTime: "2026-10-25T15:00:00.000-00:00", endTime: "2026-10-25T17:00:00.000-00:00", status: "Cancelled" },
  ] });
  assert.deepEqual(ext, [{ iso: "2026-10-24", from: 13, to: 16 }, { iso: "2026-10-25", from: 14, to: 16 }]);
  assert.match(checkChange(r, { iso: "2026-10-25", from: 15, to: 17 }, [r], NOW, ext), /already on the MLS \(2:00 PM to 4:00 PM\)/);
  assert.equal(checkChange(r, { iso: "2026-10-25", from: 10, to: 12 }, [r], NOW, ext), null);       // cancelled entry doesn't block
  assert.equal(checkChange(r, { iso: "2026-10-24", from: 14, to: 17 }, [r], NOW, ext), null);       // its own entry doesn't block
  assert.equal(checkChange(r, { iso: "2026-10-25", from: 16, to: 18 }, [r], NOW, ext), null);       // back to back is fine
});

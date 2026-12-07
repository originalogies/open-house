import crypto from "node:crypto";
import { listRequests, getRequest, saveRequest } from "./requests.mjs";
import { sendTeamAlert } from "./email.mjs";
import { chicagoToUtc } from "./time.mjs";
import {
  mode, needsDispatch, buildPayload, postWebhook, deliveryBackoff, STALL_MS, MAX_DELIVERY,
  getInflight, setInflight, clearInflight, logEvent,
} from "./mls.mjs";

// Sends at most one MLS job to the AI agent (the MLS bot) at a time, so parallel runs never share
// the NTREIS login. A job is needed whenever what the MLS should show for a request differs from
// what the bot last confirmed (see mls.mjs). Runs every minute (mls-sync), and right away when the
// team presses Start or Retry on a request page; those pass a shorter timeoutMs so the webhook call
// fits inside a page request.
export async function runSync({ timeoutMs } = {}) {
  if (mode() === "off") return;
  const now = Date.now();

  // 1. A job is already out. Wait for its callback, unless it has stalled.
  const inflight = await getInflight();
  if (inflight) {
    if (now - inflight.sentAt < STALL_MS) return;
    const r = await getRequest(inflight.requestId);
    if (r?.sync?.job?.id === inflight.jobId && !r.sync.job.done) {
      Object.assign(r.sync.job, { done: true, finishedAt: now, result: "stalled" });
      r.sync.state = "failed"; r.sync.message = "No result from the AI agent within 30 minutes.";
      await saveRequest(r);
      await logEvent(r.id, "mls_stalled", { jobId: inflight.jobId, note: r.sync.message });
      await sendTeamAlert(r, "booking stalled", r.sync.message).catch((e) => console.error("alert failed", e.message));
    }
    await clearInflight();
  }

  // 2. Pick the request whose open house starts soonest among those that need a job.
  const due = (await listRequests())
    .map((r) => ({ r, d: needsDispatch(r, now) }))
    .filter((x) => x.d)
    .sort((a, b) => chicagoToUtc(a.r.iso, a.r.from) - chicagoToUtc(b.r.iso, b.r.from));
  if (!due.length) return;
  const { d } = due[0];

  // 3. Take the one job slot, then record the job before sending, so a fast callback finds it.
  // Blobs has no compare-and-set, so read the slot back: if a run that started at the same moment
  // (the minute's run and a Start press) wrote after us, that run sends and this one stops.
  const jobId = `job_${crypto.randomBytes(8).toString("hex")}`;
  await setInflight({ requestId: due[0].r.id, jobId, sentAt: now });
  if ((await getInflight())?.jobId !== jobId) return;
  // The list above may be seconds old: read the request again, and if the team changed or cancelled
  // it since, it needs a different job, which the next run sends.
  const r = await getRequest(due[0].r.id);
  if (needsDispatch(r || {}, now)?.key !== d.key) { await clearInflight(); return; }
  r.sync = { ...(r.sync || {}), state: "booking", job: { id: jobId, action: d.action, key: d.key, from: d.from, to: d.to, sentAt: now, done: false } };
  await saveRequest(r);

  const payload = buildPayload(r, d, jobId);
  try {
    const { runId } = await postWebhook(payload, now, timeoutMs);
    await updateJob(r.id, jobId, (x) => {
      x.sync.delivery = null;
      if (runId) x.sync.job.runId = runId; // the Cursor run working on it, for looking it up there
    });
    await logEvent(r.id, "mls_job_sent", { jobId, runId, action: d.action, dryRun: payload.dry_run,
      note: `${d.action}${payload.dry_run ? " (dry run)" : ""} sent to the AI agent${runId ? ` (Cursor run ${runId})` : ""}` });
  } catch (e) {
    // Delivery failed: nothing reached the bot, so it is safe to send again later.
    let attempts = 0;
    const saved = await updateJob(r.id, jobId, (x) => {
      if (x.sync.job.done) return false; // the bot called back after all
      attempts = (x.sync.delivery?.key === d.key ? x.sync.delivery.attempts : 0) + 1;
      x.sync.delivery = { key: d.key, attempts, nextTryAt: now + deliveryBackoff(attempts) };
      if (attempts >= MAX_DELIVERY) {
        Object.assign(x.sync.job, { done: true, finishedAt: now, result: "delivery_failed" });
        x.sync.state = "failed"; x.sync.message = `Could not reach the AI agent after ${attempts} tries: ${e.message}`;
      } else {
        x.sync.job = null; x.sync.state = "idle";
      }
    });
    await clearInflight();
    if (!saved) return;
    await logEvent(r.id, "mls_delivery_failed", { attempts, note: e.message.slice(0, 300) });
    if (attempts >= MAX_DELIVERY) await sendTeamAlert(saved, "bot unreachable", saved.sync.message).catch((x) => console.error("alert failed", x.message));
  }
}

// Changes this run's job on the request as it is saved now, not on the copy read before the webhook call:
// the team may have changed the request while the call was out, or the bot may already have called back
// (mls-callback). Nothing is saved if the request no longer carries this job, or if `change` returns false.
async function updateJob(id, jobId, change) {
  const r = await getRequest(id);
  if (r?.sync?.job?.id !== jobId || change(r) === false) return null;
  await saveRequest(r);
  return r;
}

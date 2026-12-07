import { listRequests, getRequest, saveRequest } from "../lib/requests.mjs";
import { sendReminder, sendFeedbackAsk } from "../lib/email.mjs";
import { textAgent } from "../lib/texts.mjs";
import { feedbackStep } from "../lib/feedback.mjs";
import { chicagoNow, addDays, chicagoToUtc } from "../lib/time.mjs";
import { getCutoff } from "../lib/settings.mjs";
import { cutoffInfo, weekSatOf } from "../lib/week.mjs";

// Runs every 30 minutes, on the hour and half hour, when open houses end. Sends reminders at 9 AM Central for open houses happening tomorrow, expires
// requests nobody answered before the Friday cutoff or before they start, and asks agents for feedback after they host. Each of those
// emails to the agent is followed by a text when texts are on (texts.mjs); a text that fails doesn't resend the email.
export default async () => {
  const { date, hour, minute } = chicagoNow();
  const all = await listRequests();

  // Pending requests expire once the (current) cutoff for their week (Monday to Sunday) has passed. One the team is approving with
  // the AI agent, or one the team added for an agent (its hours held), isn't bound by the cutoff: it waits until its
  // day has passed.
  const cutoff = await getCutoff();
  // Any other pending request also expires once its start time has passed (a weekday one would otherwise wait for Friday).
  const stale = (x) => x.status === "pending" && (x.approving || x.addedBy ? x.iso < date
    : Date.now() > Math.min(cutoffInfo(weekSatOf(x.iso), cutoff).ms, chicagoToUtc(x.iso, x.from).getTime()));
  for (const x of all.filter(stale)) await update(x.id, (r) => { if (!stale(r)) return false; r.status = "expired"; });
  // Feedback: asked when the open house ends, reminded once 3 hours after it ends if none has come in (feedbackStep).
  // Each is checked again on a fresh copy just before it's sent, since feedback may have come in during this run.
  for (const x of all) {
    if (!feedbackStep(x)) continue;
    const r = await getRequest(x.id), step = r && feedbackStep(r);
    if (!step) continue;
    try { await sendFeedbackAsk(r, step === "remind"); }
    catch (e) { console.error("feedback email failed", r.id, e.message); continue; }
    await update(r.id, (y) => { y[step === "ask" ? "feedbackAskedAt" : "feedbackRemindedAt"] = Date.now(); });
    await textAgent(r, step === "ask" ? "feedbackAsk" : "feedbackRemind");
  }

  if (hour !== 9 || minute >= 30) return; // once, on the 9:00 run
  const tomorrow = addDays(date, 1);
  const due = (x) => x.status === "approved" && !x.reminderSent && x.iso === tomorrow;
  for (const x of all.filter(due)) {
    const r = await getRequest(x.id);
    if (!r || !due(r)) continue;
    try { await sendReminder(r); } catch (e) { console.error("reminder failed", r.id, e.message); continue; }
    await update(r.id, (y) => { y.reminderSent = true; });
    await textAgent(r, "reminder");
  }
};
export const config = { schedule: "0,30 * * * *" };

// Changes a request as it is saved now, not the copy read at the start of the run: the emails take time, and an
// agent's feedback, a cancel or an approval may have been saved meanwhile. Nothing is saved if `change` returns false.
async function update(id, change) {
  const r = await getRequest(id);
  if (!r || change(r) === false) return null;
  await saveRequest(r);
  return r;
}

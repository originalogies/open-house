import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { forVisitor, offeredListings, snapshot } from "../lib/listings.mjs";
import { listRequests, saveRequest, newId, overlaps, historyFor, openRequestsOf, holdsSlot, cleanSecondary, activeAgentDirectory } from "../lib/requests.mjs";
import { listAgreements } from "../lib/agreement.mjs";
import { getRoster } from "../lib/texts.mjs";
import { sendRequestReceived, sendRequestSent, siteFor } from "../lib/email.mjs";
import { fmtRange, chicagoNow, chicagoToUtc, onStep } from "../lib/time.mjs";
import { currentWeek } from "../lib/settings.mjs";
import { openDays } from "../lib/week.mjs";
import { getLimits, limitFor, overLimit, LIMIT_MESSAGE } from "../lib/limits.mjs";

// GET  /api/requests -> the signed-in agent's own requests (history and status)
// POST /api/requests -> submit a new request; secondary: { email } adds a secondary agent from /api/agents
export default forVisitor(async (req) => {
  if (req.method === "GET") {
    const [user, all] = await Promise.all([currentUser(req), listRequests()]); // read together
    if (!user) return json(401, { error: "signed_out" });
    if (user.mustSign) return json(403, { error: "agreement_required" });
    return json(200, { requests: historyFor(all, user.email) });
  }
  if (req.method !== "POST" || !sameOrigin(req)) return json(405, { error: "method_not_allowed" });
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (user.mustSign) return json(403, { error: "agreement_required" }); // not until they sign the agreement

  const [week, limits] = await Promise.all([currentWeek(), getLimits()]);
  const b = await req.json().catch(() => null);
  let offered;
  try { offered = await offeredListings(week); } catch { return json(502, { error: "listings_unavailable", message: "Listings are unavailable right now. Try again shortly." }); }
  const listing = b && offered.find((l) => l.mls === String(b.mls));
  const from = Number(b?.from), to = Number(b?.to);
  // Over the agent's listing limit: only the team can book it for them (team-new-request.mjs).
  if (listing && overLimit(listing.price, limitFor(limits, user.email))) return json(403, { error: "over_limit", message: LIMIT_MESSAGE });
  // A day the seller allows that's still ahead this week (any day, Monday to Sunday).
  if (!listing || !listing.days.includes(b.day) || !openDays(week).includes(b.day) || !onStep(from) || !onStep(to)
      || from < week.firstHour || to > week.lastHour || from >= to) {
    return json(400, { error: "invalid_request" });
  }
  const iso = week.days[b.day].iso;
  if (Date.now() >= chicagoToUtc(iso, from).getTime()) return json(409, { error: "passed", message: "That time has already passed. Pick a later time." });
  const notes = String(b.notes || "").slice(0, 1000).trim();
  const phone = String(b.phone || "").slice(0, 30).trim();
  const candidate = { mls: listing.mls, day: b.day, iso, from, to };
  if (listing.external.some((x) => x.day === b.day && x.from < to && from < x.to)) {
    return json(409, { error: "taken", message: "That time already has an open house on the MLS." });
  }

  const all = await listRequests();
  // A secondary agent, picked from the same list /api/agents gives the page.
  let secondary = null;
  if (b.secondary?.email) {
    const [agreements, roster] = await Promise.all([listAgreements().catch(() => []), getRoster().catch(() => ({ agents: [] }))]);
    const s = cleanSecondary({ email: b.secondary.email }, user.email, activeAgentDirectory(all, agreements, roster, user.email));
    if (s.error) return json(400, { error: "invalid_secondary", message: s.error });
    secondary = s.secondary;
  }
  const mineLive = openRequestsOf(all, user.email, chicagoNow().date);
  if (mineLive.length >= 12) return json(429, { error: "too_many", message: "Too many open requests. Wait for some to be answered." });
  if (mineLive.some((r) => overlaps(r, candidate))) return json(409, { error: "overlap", message: "You already have a request that overlaps those hours." });
  if (all.some((r) => holdsSlot(r) && overlaps(r, candidate))) return json(409, { error: "taken", message: "Those hours were just taken. Pick another time." });

  const record = { id: newId(), ...candidate, listing: snapshot(listing), notes, phone, agent: { email: user.email, name: user.name }, ...(secondary ? { secondary } : {}),
    site: siteFor(new URL(req.url).origin), status: "pending", createdAt: Date.now(), reminderSent: false };
  await saveRequest(record);

  const others = all.filter((r) => r.mls === listing.mls && r.status === "pending" && r.iso === iso)
    .map((r) => `${r.agent.name}, ${fmtRange(r.from, r.to)}`).join("; ");
  try {
    await Promise.all([sendRequestReceived(record, others), sendRequestSent(record)]);
  } catch (e) {
    console.error("email failed", e.message);
    return json(502, { error: "email_failed", id: record.id, message: "Your request was saved but the notification emails failed. Let the team know." });
  }
  return json(200, { ok: true, id: record.id });
});
export const config = { path: "/api/requests" };

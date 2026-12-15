import { json, currentUser } from "../lib/shared.mjs";
import { forVisitor, offeredListings, publicListing } from "../lib/listings.mjs";
import { listRequests, holdsSlot } from "../lib/requests.mjs";
import { currentWeek } from "../lib/settings.mjs";
import { openDays } from "../lib/week.mjs";
import { openCancelRequest } from "../lib/changes.mjs";
import { getLimits, limitFor, overLimit, LIMIT_MESSAGE } from "../lib/limits.mjs";

export default forVisitor(async (req) => {
  // Independent reads run together; the requests are read while the listings load.
  const [user, week, limits] = await Promise.all([currentUser(req), currentWeek(), getLimits()]);
  if (!user) return json(401, { error: "signed_out" });
  if (user.mustSign) return json(403, { error: "agreement_required" }); // not until they sign the agreement
  const requests = listRequests();
  let offered;
  try { offered = await offeredListings(week); }
  catch (e) { console.error(e.message); requests.catch(() => {}); return json(502, { error: "listings_unavailable" }); }

  // week: all seven days, Monday to Sunday; open: the ones still ahead, which agents can request. A home whose
  // days have all passed this week isn't listed.
  const open = openDays(week);
  offered = offered.filter((l) => l.days.some((k) => open.includes(k)));
  const all = (await requests).filter((r) => Object.values(week.days).some((d) => d.iso === r.iso));
  const live = (r) => r.status === "pending" || r.status === "approved";
  const dayKey = (iso) => Object.keys(week.days).find((k) => week.days[k].iso === iso);
  // Homes over the agent's listing limit still show, marked locked: the portal grays them out and won't book them.
  const limit = limitFor(limits, user.email);
  const listings = offered.map((l) => ({
    ...publicListing(l),
    ...(overLimit(l.price, limit) && { locked: true }),
    // Hours locked by someone else's approved request, or already on the MLS.
    taken: [
      ...all.filter((r) => r.mls === l.mls && holdsSlot(r) && r.agent.email !== user.email).map((r) => ({ day: dayKey(r.iso), from: r.from, to: r.to })),
      ...l.external,
    ],
    mine: all.filter((r) => r.mls === l.mls && r.agent.email === user.email && live(r)).map((r) => ({ id: r.id, day: dayKey(r.iso), from: r.from, to: r.to, status: r.status, cancelRequested: openCancelRequest(r),
      secondary: r.secondary?.name || null })), // the secondary agent's name (requests.mjs)
  }));
  return json(200, { week: week.days, open, weekLabel: week.label, firstHour: week.firstHour, lastHour: week.lastHour, closesLabel: week.closesLabel, cutoffEnabled: week.cutoffEnabled, closed: false, limit, lockedMessage: LIMIT_MESSAGE, listings });
});
export const config = { path: "/api/listings" };

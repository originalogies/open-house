import { overlaps, holdsSlot } from "./requests.mjs";
import { FIRST_HOUR, LAST_HOUR, dayKeyOf, DAY_NAMES } from "./week.mjs";
import { chicagoToUtc, fmtHour, onStep } from "./time.mjs";

// Rules for changing or cancelling a request after it was made. Changes and cancellations are
// not limited by the weekly request cutoff; they stay open until the open house starts.

export { dayKeyOf }; // any day of the week can have an open house (week.mjs)
const startMs = (r) => chicagoToUtc(r.iso, r.from).getTime();

const fmtH = fmtHour;
const sameBlock = (a, b) => !!a && !!b && a.iso === b.iso && a.from === b.from && a.to === b.to;

// Team changes the date or hours of an approved open house. Returns an error message or null.
// `external` is the listing's open houses already on the MLS ([{ iso, from, to }], from Repliers).
// The request's own MLS entry is ignored, since it's the one being moved. With `enteredByHand` the team keeps the MLS
// in step by hand, so an MLS open house at exactly the new hours is this one: they're making the portal match it
// (say the hours were typed in wrong here but right on the MLS).
export function checkChange(r, next, all, now = Date.now(), external = [], { enteredByHand = false } = {}) {
  if (r.status !== "approved") return "Only approved open houses can be changed.";
  if (now >= startMs(r)) return "This open house has already started.";
  const { iso, from, to } = next;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) || Number.isNaN(Date.parse(`${iso}T12:00:00Z`))) return "Pick a valid date.";
  if (!onStep(from) || !onStep(to) || from < FIRST_HOUR || to > LAST_HOUR || from >= to) return "Pick times between 9:00 AM and 7:00 PM, on the hour or half hour.";
  if (now >= chicagoToUtc(iso, from).getTime()) return "That time has already passed.";
  if (iso === r.iso && from === r.from && to === r.to) return "That's the same time it already has.";
  const moved = { ...r, iso, from, to };
  if (all.some((x) => x.id !== r.id && holdsSlot(x) && overlaps(x, moved))) return "Another approved open house already holds those hours.";
  const own = [r.sync?.current, { iso: r.iso, from: r.from, to: r.to }, enteredByHand && next];
  const clash = external.find((e) => !own.some((o) => sameBlock(o, e)) && e.iso === iso && e.from < to && from < e.to);
  if (clash) return `That overlaps an open house already on the MLS (${fmtH(clash.from)} to ${fmtH(clash.to)}).`;
  return null;
}

// The team adds a request for an agent (team-new-request.mjs): `next` is { mls, iso, from, to }. `days` are the days
// the seller allows ("mon" .. "sun"; week.mjs) and `external` the home's open houses already on the MLS ([{ iso, from, to }], from
// Repliers). With `enteredByHand` it's being approved as already entered on the MLS by hand, so an MLS open house at
// exactly those hours is this one. The weekly cutoff doesn't apply to the team. Returns an error message or null.
export function checkTeamAdd(next, all, { agentEmail = "", days = ["sat", "sun"], external = [], enteredByHand = false, now = Date.now() } = {}) {
  const { iso, from, to } = next;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) || Number.isNaN(Date.parse(`${iso}T12:00:00Z`))) return "Pick a valid date.";
  const day = dayKeyOf(iso);
  if (!days.includes(day)) return `The seller doesn't offer ${DAY_NAMES[day]}s for this home.`;
  if (!onStep(from) || !onStep(to) || from < FIRST_HOUR || to > LAST_HOUR || from >= to) return "Pick times between 9:00 AM and 7:00 PM, on the hour or half hour.";
  if (now >= chicagoToUtc(iso, from).getTime()) return "That time has already passed.";
  if (all.some((x) => holdsSlot(x) && overlaps(x, next))) return "Another open house already holds those hours.";
  const email = String(agentEmail).toLowerCase();
  if (all.some((x) => String(x.agent?.email || "").toLowerCase() === email && x.status === "pending" && overlaps(x, next))) {
    return "This agent already asked for those hours at this home. Approve their request instead.";
  }
  const clash = external.find((e) => e.iso === iso && e.from < to && from < e.to && !(enteredByHand && e.from === from && e.to === to));
  if (clash) return `That overlaps an open house already on the MLS (${fmtH(clash.from)} to ${fmtH(clash.to)}).`;
  return null;
}

// An agent's cancellation request that the team hasn't answered yet.
export const openCancelRequest = (r) => !!r.cancelRequest && !r.cancelRequest.outcome;

// Only the team cancels: any pending or approved request, until it starts.
export function checkCancel(r, user, now = Date.now()) {
  if (!user.team) return "Only the George & Noonan team can cancel an open house.";
  if (!["pending", "approved"].includes(r.status)) return `This request is already ${r.status}.`;
  if (now >= startMs(r)) return "This open house has already started.";
  return null;
}

// Agents ask the team to cancel their own pending or approved request, until it starts.
export function checkCancelRequest(r, user, now = Date.now()) {
  if (r.agent?.email !== user.email) return "You can only ask to cancel your own requests.";
  if (!["pending", "approved"].includes(r.status)) return `This request is already ${r.status}.`;
  if (now >= startMs(r)) return "This open house has already started.";
  if (openCancelRequest(r)) return "You've already asked to cancel this one. The George & Noonan team will get back to you.";
  return null;
}

import { saveRequest, listRequests, holdsSlot, overlaps, cleanSecondary, cleanHost, isHost, isSecondary, knownAgents } from "./requests.mjs";
import { sendUpdated, sendCancelled, sendWithdrawn, sendCancelRequested, sendCancelKept, sendConfirmed, sendSecondaryChanged, sendSecondaryRemoved,
  sendHostRemoved, sendHostChanged } from "./email.mjs";
import { getRoster, rosterMatch, fmtPhone } from "./texts.mjs";
import { endMs } from "./feedback.mjs";
import { checkChange, checkCancel, checkCancelRequest, openCancelRequest, dayKeyOf } from "./changes.mjs";
import { logEvent, mode, byHand, desiredFor, agentReady } from "./mls.mjs";
import { mlsOpenHouses, getInfo, saveInfo } from "./listings.mjs";
import { saveHome, mergeInfo, isMlsNumber } from "./homes.mjs";
import { dayMeta } from "./week.mjs";
import { fmtRange, chicagoToUtc } from "./time.mjs";
import { syncCalendar } from "./gcal.mjs";

// Team approves a pending request: from its request page (POST /api/respond), or as it's added for an agent
// (team-new-request.mjs, with `all` already read and an `added` note). To approve a home that's on the MLS the
// team picks how it goes on the MLS: method "manual" (they entered it by hand and tick mlsEntered) or "agent" (the
// AI agent enters it). With the AI agent the request keeps waiting, its hours held, until the AI agent reports the
// open house is on the MLS; then it's approved and the agent emailed (mls-callback.mjs). A team-added home that
// isn't on the MLS yet has nothing to enter. Returns { status, body } for the response.
export async function approveRequest(r, user, { method: how, mlsEntered } = {}, { all = null, added = "" } = {}) {
  const fail = (status, error, message) => ({ status, body: { error, message } });
  // An open house that has started can't be approved: its Confirmed email and invite would come too late. One already
  // being approved with the AI agent can still be finished by hand until it ends, if the AI agent couldn't enter it.
  const now = Date.now();
  if (r.approving ? now >= endMs(r) : now >= chicagoToUtc(r.iso, r.from).getTime()) {
    return fail(409, "passed", r.approving ? "This open house has already ended." : "This open house has already started, so it can't be approved.");
  }
  const onMls = isMlsNumber(r.mls);
  const method = how === "agent" ? "agent" : how === "manual" || mlsEntered === true ? "manual" : null;
  if (onMls && !method) return fail(400, "method_required", "Choose how this open house goes on the MLS first.");
  if (onMls && method === "manual" && mlsEntered !== true) return fail(400, "mls_required", "Confirm the open house is entered on the MLS first.");
  if (onMls && method === "agent" && !agentReady()) return fail(409, "agent_unavailable", "The AI agent isn't connected yet. Enter this open house on the MLS by hand.");
  if (onMls && method === "agent" && r.approving) return fail(409, "already_approving", "This request is already being approved with the AI agent.");
  if ((all || (await listRequests())).some((x) => x.id !== r.id && holdsSlot(x) && overlaps(x, r))) {
    return fail(409, "taken", "Another request already holds those hours.");
  }
  const note = (s) => [added, s].filter(Boolean).join(". ");
  const quiet = r.sendEmails === false; // the team turned off email confirmations when adding it (team-new-request.mjs)
  if (onMls && method === "agent") {
    r.mlsMethod = "agent"; r.approving = { at: Date.now(), by: user.email, byName: user.name };
    r.sync = { current: null, state: "idle" };
    await saveRequest(r);
    await logEvent(r.id, "approving", { note: note(`Approved once the AI agent has it on the MLS${mode() === "dry_run" ? ". Dry run: it fills in the form but doesn't submit, so it won't be approved this way" : ""}. ${quiet ? "Nobody is emailed: email confirmations are off" : `${r.agent.name} is emailed then`}`) }, user.email);
    return { status: 200, body: { ok: true, status: "pending", approving: true } };
  }
  r.status = "approved";
  r.decidedAt = Date.now(); r.decidedBy = user.email; r.decidedByName = user.name;
  const wasApproving = !!r.approving; delete r.approving; // entered by hand after trying the AI agent
  // By hand: the team already entered it, so the MLS matches. A home not on the MLS yet has nothing to enter.
  if (onMls) r.mlsMethod = method;
  r.sync = !onMls ? { current: null, state: "not_on_mls" } : { current: desiredFor(r), state: "manual" };
  await saveRequest(r); // single use: status is no longer pending
  const entered = !onMls ? "Home isn't on the MLS yet" : wasApproving ? "Entered on the MLS by hand instead of the AI agent" : "Entered on the MLS by hand";
  await logEvent(r.id, "approved", { note: note(quiet ? `${entered}. No emails were sent` : entered) }, user.email);
  const cal = await syncCalendar(r, { notify: !quiet, by: user.email }); // on the team's Google calendar, agents as guests
  if (quiet) return { status: 200, body: { ok: true, status: r.status } };
  try { await sendConfirmed(r, { google: !!cal?.ok }); }
  catch (e) { console.error("email failed", e.message); return fail(502, "email_failed", "Saved, but the email to the agent failed to send."); }
  return { status: 200, body: { ok: true, status: r.status } };
}

// Team cancels a pending or approved request, on its own or because the agent asked. The MLS entry
// (if any) is cancelled by the sync job, because the request's desired MLS state becomes "nothing".
export async function cancelRequest(r, user) {
  const err = checkCancel(r, user);
  if (err) return { status: 409, error: "cannot_cancel", message: err };
  const wasApproved = r.status === "approved", asked = openCancelRequest(r);
  r.status = "cancelled"; r.cancelledAt = Date.now(); r.cancelledBy = user.email; r.cancelledByName = user.name;
  if (asked) Object.assign(r.cancelRequest, { outcome: "approved", decidedAt: r.cancelledAt, decidedBy: user.email, decidedByName: user.name });
  r.seq = (r.seq || 0) + 1;
  // Entered by hand: the team removes it from the MLS by hand, so record the MLS as matching.
  // A team-added home that isn't on the MLS yet has nothing to remove.
  const onMls = isMlsNumber(r.mls), manualMls = wasApproved && onMls && byHand(r);
  if (!onMls) r.sync = { ...(r.sync || {}), current: null, state: "not_on_mls" };
  else if (manualMls) r.sync = { ...(r.sync || {}), current: null, state: "manual" };
  else if (r.sync && r.sync.state !== "booking") r.sync.state = "idle"; // MLS change pending
  await saveRequest(r);
  const note = [asked && "At the agent's request", manualMls ? "Remove it from the MLS by hand" : wasApproved ? "Queued MLS cancellation" : "Withdrawn before approval"].filter(Boolean).join(". ");
  await logEvent(r.id, "cancelled", { note }, user.email);
  const cal = wasApproved ? await syncCalendar(r, { by: user.email }) : null;
  try { await (wasApproved ? sendCancelled(r, user.name, asked, { google: !!cal?.ok }) : sendWithdrawn(r, user.name, asked)); }
  catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: "Cancelled, but the email failed to send." }; }
  return { status: 200, ok: true, manualMls: !!manualMls };
}

// Agent asks the team to cancel. Nothing changes until the team approves it (cancelRequest)
// or keeps the open house (keepRequest); the team gets an email like a new booking request.
export async function requestCancellation(r, user, reason = "") {
  const err = checkCancelRequest(r, user);
  if (err) return { status: 409, error: "cannot_request_cancel", message: err };
  r.cancelRequest = { at: Date.now(), by: user.email, byName: user.name, reason: String(reason || "").trim().slice(0, 500) };
  await saveRequest(r);
  await logEvent(r.id, "cancel_requested", { note: r.cancelRequest.reason }, user.email);
  try { await sendCancelRequested(r); }
  catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: "Your request was saved, but the email to the team failed to send. Let them know directly." }; }
  return { status: 200, ok: true };
}

// Link a team-added home to its MLS listing once it's on the MLS. The team's settings (published,
// Priority, days, instructions, access details) and the home's requests move to the MLS number.
// Approved open houses then go to the MLS bot; with automation off, the team is told which ones
// to enter on the MLS by hand.
export async function linkHome(home, mls, user) {
  const [homeInfo, mlsInfo] = await Promise.all([getInfo(home.id), getInfo(mls)]);
  await saveInfo(mls, mergeInfo(homeInfo, mlsInfo));
  const manual = mode() === "off", now = Date.now(), enterByHand = [];
  let moved = 0;
  for (const r of (await listRequests()).filter((x) => x.mls === home.id)) {
    r.mls = mls; r.listing = { ...r.listing, mls }; delete r.listing.teamAdded;
    const upcoming = r.status === "approved" && chicagoToUtc(r.iso, r.to).getTime() > now;
    if (r.status === "approved") r.sync = manual ? { current: desiredFor(r), state: "manual" } : { current: null, state: "idle" }; // idle: the bot adds it
    if (upcoming && manual) enterByHand.push(`${dayMeta(r.iso).label}, ${dayMeta(r.iso).date}, ${fmtRange(r.from, r.to)} (${r.agent.name})`);
    await saveRequest(r);
    await logEvent(r.id, "linked", { note: `Home linked to MLS# ${mls}${upcoming ? (manual ? ". Enter this open house on the MLS by hand" : ". Queued for the MLS bot") : ""}` }, user.email);
    moved++;
  }
  Object.assign(home, { linkedMls: mls, linkedAt: now, linkedBy: user.email });
  await saveHome(home);
  return { status: 200, ok: true, moved, enterByHand };
}

// Team adds, changes or takes off the secondary agent on a pending or approved request (POST /api/manage
// "secondary", from its request page). Like Add a request, the team may name anyone, not just agents on the list.
// Once it's approved and still to come, the new secondary agent is emailed the confirmation (access details and
// calendar invite), the one taken off gets a calendar cancellation, and the hosting agent is told. Before approval
// nobody is emailed: the secondary agent gets the confirmation when it's approved. After it ends, or with email
// confirmations off for it, the change is only recorded (reports count it).
export async function setSecondary(r, user, input) {
  if (!["pending", "approved"].includes(r.status)) return { status: 409, error: "cannot_change", message: `This open house was ${r.status}, so its secondary agent can't change.` };
  const { secondary, error } = cleanSecondary(input, r.agent.email);
  if (error) return { status: 400, error: "invalid_secondary", message: error };
  const old = r.secondary || null;
  if (old?.email === secondary?.email && old?.name === secondary?.name) return { status: 200, ok: true };
  const someoneElse = (old?.email || "") !== (secondary?.email || ""); // not just a corrected name
  const emails = someoneElse && r.status === "approved" && r.sendEmails !== false && Date.now() < endMs(r);
  if (secondary) r.secondary = secondary; else delete r.secondary;
  if (emails) r.seq = (r.seq || 0) + 1; // the calendar event's guests changed
  await saveRequest(r);
  const what = !old ? `${secondary.name} added` : !secondary ? `${old.name} taken off` : someoneElse ? `${old.name} replaced by ${secondary.name}` : `Name corrected to ${secondary.name}`;
  const why = !someoneElse || r.status === "pending" ? "" : r.sendEmails === false ? ". Nobody was emailed: email confirmations are off" : !emails ? ". Nobody was emailed: the open house has ended" : "";
  await logEvent(r.id, "secondary", { note: what + why }, user.email);
  // The calendar event's guests follow, even with email confirmations off (then Google emails nobody).
  const cal = someoneElse && r.status === "approved" ? await syncCalendar(r, { notify: emails, by: user.email }) : null;
  if (!emails) return { status: 200, ok: true };
  const google = !!cal?.ok;
  try {
    if (secondary) await sendConfirmed(r, { to: [secondary.email], google });
    if (old) await sendSecondaryRemoved(r, old, user.name, { google });
    await sendSecondaryChanged(r, old, user.name, { google });
  } catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: "Saved, but an email failed to send." }; }
  return { status: 200, ok: true };
}

// Team puts another agent in as host of a pending or approved open house (POST /api/manage "host", from its request
// page), say when the agent can't make it and someone else takes over. Like the secondary agent, the team may name
// anyone. When the new host is the secondary agent the two swap: the agent who was hosting becomes the secondary agent.
// Everything that follows the host follows the new one: the Reminder and its text, the feedback request, My Requests,
// reports. An open cancellation request from the agent who was hosting is closed.
// While it's approved and still to come (and email confirmations are on), the team picks two emails: the
// confirmation with the access details and calendar invite to the new host (`emailNew`), and a note to the agent who
// was hosting (`emailFormer`, with the team's optional `note`, and a calendar cancellation unless they stay on as the
// secondary agent). The secondary agent, if any, and the team are told either way. Before approval only the note can
// go; the new host gets the confirmation when it's approved. After it ends, or with email confirmations off, the
// change is only recorded. Returns { status, ok } with a `message` when the new host is on another open house then.
export async function setHost(r, user, input, { emailNew = true, emailFormer = true, note = "" } = {}) {
  if (!["pending", "approved"].includes(r.status)) return { status: 409, error: "cannot_change", message: `This open house was ${r.status}, so its agent can't change.` };
  const { host, error } = cleanHost(input);
  if (error) return { status: 400, error: "invalid_host", message: error };
  const old = { email: String(r.agent.email || "").toLowerCase(), name: r.agent.name };
  if (host.email === old.email && host.name === old.name) return { status: 200, ok: true };
  note = String(note || "").trim().slice(0, 500);

  // Only the name changes (it was typed wrong): recorded, nobody is emailed.
  if (host.email === old.email) {
    r.agent = { ...r.agent, name: host.name };
    await saveRequest(r);
    await logEvent(r.id, "host", { note: `Name corrected to ${host.name}` }, user.email);
    return { status: 200, ok: true };
  }

  const all = await listRequests(), swapped = r.secondary?.email === host.email, approved = r.status === "approved";
  const quiet = r.sendEmails === false, ended = Date.now() >= endMs(r), live = approved && !quiet && !ended;
  const tellFormer = !!emailFormer && !quiet && !ended, confirmNew = live && !!emailNew;
  r.agent = host;
  r.phone = await phoneOf(host, all);
  if (swapped) r.secondary = old; // the agent who was hosting stays on as the secondary agent
  const closed = openCancelRequest(r);
  if (closed) Object.assign(r.cancelRequest, { outcome: "moved", decidedAt: Date.now(), decidedBy: user.email, decidedByName: user.name });
  if (live) r.seq = (r.seq || 0) + 1; // the calendar event's guests changed
  await saveRequest(r);

  const emailed = quiet ? ["Nobody was emailed: email confirmations are off"] : ended ? ["Nobody was emailed: the open house has ended"] : [
    approved && (confirmNew ? `${host.name} was emailed the confirmation` : `${host.name} wasn't emailed the confirmation`),
    !approved && `${host.name} gets the confirmation once it's approved`,
    tellFormer ? `${old.name} was told` : `${old.name} wasn't emailed`,
  ];
  await logEvent(r.id, "host", { note: [`${old.name} replaced by ${host.name}`, swapped && `${old.name} is now the secondary agent`,
    closed && `${old.name}'s cancellation request is closed`, ...emailed, note && `Note: ${note}`].filter(Boolean).join(". ") }, user.email);

  // The calendar event's guests follow. Google emails them only when both emails go, so an email the team turned off
  // doesn't reach that agent from Google instead; the emails that do go then carry the calendar file.
  const notify = confirmNew && tellFormer;
  const cal = approved ? await syncCalendar(r, { notify, by: user.email }) : null;
  const google = notify && !!cal?.ok;
  try {
    if (confirmNew) await sendConfirmed(r, { to: [host.email], google });
    if (tellFormer) await sendHostRemoved(r, old, user.name, note, { google, swapped });
    if (live) await sendHostChanged(r, old, user.name, { google, swapped, confirmed: confirmNew });
  } catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: "Saved, but an email failed to send." }; }
  const busy = !ended && all.find((x) => x.id !== r.id && ["pending", "approved"].includes(x.status) && x.iso === r.iso && x.from < r.to && r.from < x.to
    && (isHost(x, host.email) || isSecondary(x, host.email)));
  return { status: 200, ok: true, ...(busy && { message: `Heads up: ${host.name} is also on the open house at ${busy.listing.addr}, ${fmtRange(busy.from, busy.to)}, that day.` }) };
}

// The new host's phone, for the emails and the calendar event: the newest one on their own requests, else the roster's.
async function phoneOf(who, all) {
  const known = knownAgents(all).find((p) => p.email === who.email)?.phone;
  if (known) return known;
  const roster = await getRoster().catch(() => ({ agents: [] }));
  return fmtPhone(rosterMatch(roster, who)?.phone) || "";
}

// Team turns down the agent's cancellation request; the open house stays as it is.
export async function keepRequest(r, user) {
  if (!openCancelRequest(r)) return { status: 409, error: "no_cancel_request", message: "There's no cancellation request to answer." };
  Object.assign(r.cancelRequest, { outcome: "kept", decidedAt: Date.now(), decidedBy: user.email, decidedByName: user.name });
  await saveRequest(r);
  await logEvent(r.id, "cancel_kept", {}, user.email);
  try { await sendCancelKept(r, user.name); }
  catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: "Kept, but the email to the agent failed to send." }; }
  return { status: 200, ok: true };
}

// Team moves an approved open house to a new date or hours. The sync job then sends an "update".
export async function changeRequest(r, user, next) {
  const all = await listRequests();
  // Open houses entered on the MLS outside the portal. If Repliers can't be reached the change still
  // goes through (the MLS bot also stops on an overlapping entry), but the team is told it wasn't checked.
  let external = [], warning = null;
  try { external = await mlsOpenHouses(r.mls); }
  catch (e) { console.error("Repliers check failed", e.message); warning = "Couldn't check the MLS for other open houses at that time. Double-check the listing."; }
  const err = checkChange(r, next, all, Date.now(), external, { enteredByHand: isMlsNumber(r.mls) && byHand(r) });
  if (err) return { status: 409, error: "cannot_change", message: err };
  const before = { iso: r.iso, from: r.from, to: r.to };
  Object.assign(r, { iso: next.iso, day: dayKeyOf(next.iso), from: next.from, to: next.to });
  r.seq = (r.seq || 0) + 1;
  r.reminderSent = false; // the reminder goes out again for the new date
  (r.history ||= []).push({ at: Date.now(), by: user.email, before, after: { iso: r.iso, from: r.from, to: r.to } });
  // Entered by hand: the team updates the MLS by hand, so record the MLS as matching.
  // A team-added home that isn't on the MLS yet has nothing to update there.
  const onMls = isMlsNumber(r.mls), manualMls = onMls && byHand(r);
  if (!onMls) r.sync = { ...(r.sync || {}), current: null, state: "not_on_mls" };
  else if (manualMls) r.sync = { ...(r.sync || {}), current: desiredFor(r), state: "manual" };
  else if (r.sync && r.sync.state !== "booking") r.sync.state = "idle"; // MLS change pending
  await saveRequest(r);
  await logEvent(r.id, "changed", { before, after: { iso: r.iso, from: r.from, to: r.to }, note: [manualMls ? "Update the MLS by hand" : "Queued MLS update", warning].filter(Boolean).join(". ") }, user.email);
  const cal = await syncCalendar(r, { by: user.email });
  try { await sendUpdated(r, before, user.name, { google: !!cal?.ok }); }
  catch (e) { console.error("email failed", e.message); return { status: 502, error: "email_failed", message: ["Changed, but the email failed to send.", warning].filter(Boolean).join(" ") }; }
  return { status: 200, ok: true, manualMls, ...(warning && { message: warning }) };
}

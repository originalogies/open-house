import { AsyncLocalStorage } from "node:async_hooks";
import Handlebars from "handlebars";
import * as T from "./templates.generated.mjs";
import { getInfo, agentInstructions } from "./listings.mjs";
import { dayMeta } from "./week.mjs";
import { fmtRange, fmtArrival, fmtReceived, chicagoToUtc } from "./time.mjs";

export const SITE = "https://open-house.synergyrealtors.com";
// Links in emails point back to the site the request was made on, so local tests link to localhost.
// Only the production site and localhost are trusted.
export const siteFor = (origin) => (origin === SITE || /^http:\/\/localhost:\d+$/.test(origin) ? origin : SITE);
const FROM = "George & Noonan Open Houses <openhouse@synergyrealtors.com>";
export const TEAM_TO = () => (process.env.TEAM_EMAIL || "team@georgeandnoonan.com").split(",").map((s) => s.trim());
// The George & Noonan team's calendar: the organizer of every open house's calendar event, listed as a
// guest, and sent every email that carries the event (Confirmed, Updated, Cancelled) whatever TEAM_EMAIL is.
export const TEAM_CALENDAR = { name: "George & Noonan Team", email: "team@georgeandnoonan.com" };
// Where an agent's feedback goes: the George & Noonan team's inbox, whatever TEAM_EMAIL is (FEEDBACK_EMAIL overrides
// it, e.g. with your own address while testing).
export const FEEDBACK_TO = () => (process.env.FEEDBACK_EMAIL || "team@georgeandnoonan.com").split(",").map((s) => s.trim());
const withCalendar = (to) => [...new Set([...to, TEAM_CALENDAR.email])];
// The agents on an open house: the one hosting it, and the secondary agent when there is one (r.secondary,
// requests.mjs). Both get the Confirmed, Reminder, Updated and Cancelled emails; the rest go to the hosting agent alone.
const agentsOf = (req) => [req.agent.email, ...(req.secondary?.email ? [req.secondary.email] : [])];
const firstOf = (name) => String(name || "").split(" ")[0];

const money = (n) => "$" + n.toLocaleString("en-US");
const compile = Object.fromEntries(Object.entries(T).map(([k, v]) => [k, Handlebars.compile(v)]));

const site = (req) => req.site || SITE;
// A home's street and city, the way every address reads on the site: "200 Murano Place, Southlake".
const place = (l) => [l.addr, l.city].filter(Boolean).join(", ");

// The listing photo cropped to a 3:2 landscape (1072x715, shown at 536x357) by Netlify's image CDN, so a
// portrait photo doesn't run tall; email apps can't be relied on to crop. The sources it may fetch are
// listed under [images] in netlify.toml. Team-added homes keep photos on this site ("/api/home-photo?...").
export const emailPhotoUrl = (req) => {
  const img = String(req.listing.img || "");
  const src = img.startsWith("/") ? `${SITE}${img}` : `https://cdn.repliers.io/${img}?class=large`;
  return `${site(req)}/.netlify/images?url=${encodeURIComponent(src)}&w=1072&h=715&fit=cover&fm=jpg&q=80`;
};

export function fields(req, extra = {}) {
  const l = req.listing;
  const d = dayMeta(req.iso);
  return {
    address: l.addr, city: l.city, zip: l.zip, mls_number: l.mls, list_price: money(l.price),
    photo_url: emailPhotoUrl(req),
    // By address: requests saved before the coordinate fix carry a longitude without its minus sign.
    map_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${l.addr}, ${l.city}, TX ${l.zip}`)}`,
    listing_url: site(req),
    request_id: req.id, day_name: d.label, date: d.date, time_range: fmtRange(req.from, req.to),
    received_at: fmtReceived(req.createdAt), agent_notes: req.notes || "",
    relative_day: "tomorrow", arrival_time: fmtArrival(req.from),
    agent_name: req.agent.name, agent_first_name: (req.agent.name || "").split(" ")[0] || req.agent.name,
    agent_phone: req.phone || "", agent_email: req.agent.email,
    secondary_name: req.secondary?.name || "", secondary_email: req.secondary?.email || "",
    approver_name: req.decidedByName || "", approved_at: req.decidedAt ? fmtReceived(req.decidedAt) : "",
    ics_url: `${site(req)}/api/ics?id=${req.id}`, google_calendar: false,
    instructions: [],
    ...extra,
  };
}

// The open house's calendar UID, the same for the life of the request. The event on the team's Google calendar has
// it too (gcal.mjs), so a calendar file sent when Google Calendar didn't take a change lines up with it.
export const uidOf = (req) => `${req.id}@open-house.synergyrealtors.com`;

// RFC 5545 calendar file for an approved request. The UID stays the same for the life of the
// request; SEQUENCE goes up on every change so calendars update the existing event, and a
// cancelled request produces METHOD:CANCEL so calendars remove it.
export function ics(req) {
  const l = req.listing;
  const iso = req.iso;
  const cancelled = req.status === "cancelled";
  const z = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const esc = (s) => String(s).replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
  // Guests: the hosting agent, the secondary agent when there is one, and the George & Noonan team. Names are
  // quoted; a name can't contain a quote.
  const who = (name, email) => `CN="${String(name || email).replace(/["\r\n]/g, "")}":mailto:${email}`;
  const guest = (name, email) => `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE;${who(name, email)}`;
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//George & Noonan//Open House//EN", `METHOD:${cancelled ? "CANCEL" : "PUBLISH"}`, "BEGIN:VEVENT",
    `UID:${uidOf(req)}`, `SEQUENCE:${req.seq || 0}`, `DTSTAMP:${z(new Date())}`,
    `DTSTART:${z(chicagoToUtc(iso, req.from))}`, `DTEND:${z(chicagoToUtc(iso, req.to))}`,
    `SUMMARY:${esc("Open house: " + place(l))}`, `LOCATION:${esc(`${l.addr}, ${l.city}, TX ${l.zip}`)}`,
    `ORGANIZER;${who(TEAM_CALENDAR.name, TEAM_CALENDAR.email)}`,
    guest(req.agent.name, req.agent.email), ...(req.secondary?.email ? [guest(req.secondary.name, req.secondary.email)] : []),
    guest(TEAM_CALENDAR.name, TEAM_CALENDAR.email),
    ...(cancelled ? ["STATUS:CANCELLED"] : ["BEGIN:VALARM", "TRIGGER:-PT30M", "ACTION:DISPLAY", "DESCRIPTION:Open house starts soon", "END:VALARM"]),
    "END:VEVENT", "END:VCALENDAR",
  ].map(fold).join("\r\n") + "\r\n";
}

// Calendar lines longer than 75 bytes continue on the next line after a space (RFC 5545 folding).
function fold(line) {
  const parts = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (parts.length ? 74 : 75)) { parts.push(cur); cur = ""; }
    cur += ch;
  }
  return [...parts, cur].join("\r\n ");
}

// Email previews (Settings > Emails, email-previews.mjs): inside capture(), send() keeps each message instead of
// sending it, and a listing's access details and instructions come from the sample. It's scoped to that call, so
// an email being sent for real at the same moment still goes out.
const previewing = new AsyncLocalStorage();
export async function capture(fn, info) {
  const box = { sent: [], info };
  await previewing.run(box, fn);
  return box.sent;
}
const infoOf = (mls) => previewing.getStore()?.info || getInfo(mls);
// For texts.mjs: inside capture(), texts are kept in the same box instead of being sent.
export const previewBox = () => previewing.getStore();

async function send({ to, subject, html, replyTo, attachments }) {
  const box = previewing.getStore();
  if (box) { box.sent.push({ to, subject, html, replyTo, attachments }); return; }
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, html, reply_to: replyTo, attachments }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

// Request Received -> team (never contains access details).
export const sendRequestReceived = (req, others) =>
  send({
    to: TEAM_TO(), replyTo: req.agent.email,
    subject: `Open house request: ${place(req.listing)}, ${dayMeta(req.iso).label} ${dayMeta(req.iso).date}, ${fmtRange(req.from, req.to)}`,
    html: compile.requestReceived(fields(req, {
      other_requests: others, // plain text list
      approve_url: `${site(req)}/respond/?id=${req.id}&action=approve`,
      decline_url: `${site(req)}/respond/?id=${req.id}&action=decline`,
    })),
  });

// Request Sent -> agent (never contains access details).
export const sendRequestSent = (req) =>
  send({
    to: req.agent.email, replyTo: TEAM_TO()[0],
    subject: `Request sent: open house at ${place(req.listing)}, ${dayMeta(req.iso).label} ${dayMeta(req.iso).date}`,
    html: compile.requestSent(fields(req)),
  });

// Confirmed -> agent, secondary agent + team, with calendar invite and access details. `to` sends it to someone else
// alone: a secondary agent the team adds after it's approved (setSecondary in actions.mjs). `google`: the open house
// is on the team's Google calendar with the agents as guests (gcal.mjs), so Google sends the invitation and the
// email carries no calendar file. The emails below that change or cancel the event take the same option.
export const sendConfirmed = async (req, { to = null, google = false } = {}) => {
  const l = req.listing, d = dayMeta(req.iso), info = await infoOf(req.mls);
  return send({
    to: to || withCalendar([...agentsOf(req), ...TEAM_TO()]), replyTo: TEAM_TO()[0],
    subject: `Confirmed: open house at ${place(l)}, ${d.label} ${d.date}, ${fmtRange(req.from, req.to)}`,
    html: compile.requestConfirmed(fields(req, { access_details: info.access || "No access details were provided. Ask the George & Noonan team.", instructions: agentInstructions(info.instr),
      ...(google && { ics_url: "", google_calendar: true }) })),
    attachments: calendarFile(req, google),
  });
};

// Reminder -> agent, secondary agent + team, day before at 9:00 AM CT.
export const sendReminder = async (req) => {
  const l = req.listing, info = await infoOf(req.mls);
  return send({
    to: [...new Set([...agentsOf(req), ...TEAM_TO()])], replyTo: TEAM_TO()[0],
    subject: `Reminder: open house at ${place(l)} tomorrow, ${fmtRange(req.from, req.to)}`,
    html: compile.reminder(fields(req, { access_details: info.access || "No access details were provided. Ask the George & Noonan team.", instructions: agentInstructions(info.instr) })),
  });
};

// Declines have no template yet: short plain note to the agent, with the team's reason when they gave one.
export const sendDeclined = (req) => {
  const l = req.listing, d = dayMeta(req.iso);
  const esc = Handlebars.escapeExpression, p = "font-family:Arial,sans-serif;font-size:15px;line-height:23px;color:#16202A;";
  const reason = req.declineReason
    ? `<div style="${p}margin:0 0 14px;padding:12px 16px;background:#F4F5F3;border-left:3px solid #9A7A3A;border-radius:4px;"><b>${esc(req.decidedByName || "The team")} wrote:</b><br>${esc(req.declineReason).replace(/\n/g, "<br>")}</div>` : "";
  return send({
    to: req.agent.email, replyTo: TEAM_TO()[0],
    subject: `Update on your open house request: ${place(l)}, ${d.label} ${d.date}`,
    html: `<p style="${p}margin:0 0 14px;">Hi ${esc((req.agent.name || "").split(" ")[0])},<br><br>The George &amp; Noonan team couldn't confirm your open house request for ${esc(place(l))} on ${d.label}, ${d.date}, ${fmtRange(req.from, req.to)}.</p>${reason}<p style="${p}margin:0;">Reply to this email if you'd like to try a different day or time.</p>`,
  });
};

// ---- changes after approval ------------------------------------------------
const plain = (html) => `<p style="font-family:Arial,sans-serif;font-size:15px;line-height:23px;color:#16202A;">${html}</p>`;
// The calendar file, unless Google Calendar already has the change (then undefined: no attachments).
const calendarFile = (req, google) => (google ? undefined : [{ filename: "open-house.ics", content: Buffer.from(ics(req)).toString("base64") }]);
const when = (iso, from, to) => { const d = dayMeta(iso); return `${d.label}, ${d.date}, ${fmtRange(from, to)}`; };

// Team changed the time of an approved open house -> agent, secondary agent + team, with an updated calendar invite.
export const sendUpdated = (req, before, byName, { google = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  return send({
    to: withCalendar([...agentsOf(req), ...TEAM_TO()]), replyTo: TEAM_TO()[0],
    subject: `Updated: open house at ${place(l)}, now ${when(req.iso, req.from, req.to)}`,
    html: plain(`Hi ${esc(firstOf(req.agent.name))}${req.secondary ? ` and ${esc(firstOf(req.secondary.name))}` : ""},<br><br>The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""} changed your open house at ${esc(place(l))}.<br><br>
      <b>Was:</b> ${esc(when(before.iso, before.from, before.to))}<br><b>Now:</b> ${esc(when(req.iso, req.from, req.to))}<br><br>
      ${google ? "Google Calendar has moved the event on your calendar." : "The attached calendar invite updates the event on your calendar."} Your access details are unchanged; you'll get a reminder the day before. Reply to this email with any questions.`),
    attachments: calendarFile(req, google),
  });
};

// Approved open house cancelled by the team (atRequest: because the agent asked) -> agent, secondary agent + team,
// with a calendar cancellation.
export const sendCancelled = (req, byName, atRequest, { google = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  return send({
    to: withCalendar([...agentsOf(req), ...TEAM_TO()]), replyTo: TEAM_TO()[0],
    subject: `Cancelled: open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`The open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} hosted by ${esc(req.agent.name)}${req.secondary ? ` with ${esc(req.secondary.name)}` : ""} has been cancelled${byName ? ` by ${esc(byName)}` : ""}${atRequest ? ` at ${esc(req.agent.name)}'s request` : ""}.<br><br>
      ${google ? "Google Calendar has taken it off your calendar." : "The attached file removes it from your calendar."} Those hours are open again for other requests.`),
    attachments: calendarFile(req, google),
  });
};

// The team added, changed or took off the secondary agent on an approved open house that's still to come
// (setSecondary in actions.mjs). The new secondary agent gets the Confirmed email (sendConfirmed with `to`);
// these tell the rest.
const secondaryChange = (old, now) => {
  const esc = Handlebars.escapeExpression;
  return !old ? ["added", `added ${esc(now.name)} as the secondary agent on`]
    : !now ? ["removed", `took ${esc(old.name)} off as the secondary agent on`]
    : ["changed", `changed the secondary agent from ${esc(old.name)} to ${esc(now.name)} on`];
};
// -> hosting agent, plus the team calendar, with the calendar invite's updated guests.
export const sendSecondaryChanged = (req, old, byName, { google = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression, [verb, did] = secondaryChange(old, req.secondary);
  return send({
    to: withCalendar([req.agent.email]), replyTo: TEAM_TO()[0],
    subject: `Secondary agent ${verb}: open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`Hi ${esc(firstOf(req.agent.name))},<br><br>The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""} ${did} your open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))}.${req.secondary ? ` ${esc(firstOf(req.secondary.name))} has been sent the confirmation with the access details.` : ""}<br><br>
      ${google ? "Google Calendar has updated the event's guests." : "The attached calendar invite updates the event."} Reply to this email with any questions.`),
    attachments: calendarFile(req, google),
  });
};
// -> the secondary agent taken off, with a calendar cancellation for them.
export const sendSecondaryRemoved = (req, old, byName, { google = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  return send({
    to: old.email, replyTo: TEAM_TO()[0],
    subject: `Update: you're off the open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`Hi ${esc(firstOf(old.name))},<br><br>The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""} took you off the open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} as the secondary agent. ${esc(req.agent.name)} is still hosting it.<br><br>
      ${google ? "Google Calendar has taken it off your calendar." : "The attached file removes it from your calendar."} Reply to this email with any questions.`),
    attachments: calendarFile({ ...req, status: "cancelled", secondary: old }, google),
  });
};

// The team put another agent in as host (setHost in actions.mjs; `swapped`: the new host was the secondary agent, and
// the one who was hosting is the secondary agent now). The new host gets the Confirmed email (sendConfirmed with `to`);
// these tell the rest.
// -> the agent who was hosting, with the team's note when they wrote one. Once it's approved it comes with a calendar
// cancellation for them, or the updated invite when they stay on as the secondary agent; before approval there's no event.
export const sendHostRemoved = (req, old, byName, note, { google = false, swapped = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression, approved = req.status === "approved", now = req.agent.name;
  const P = "font-family:Arial,sans-serif;font-size:15px;line-height:23px;color:#16202A;", para = (html, gap = 14) => `<p style="${P}margin:0 0 ${gap}px;">${html}</p>`;
  const team = `The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""}`;
  const what = approved
    ? (swapped ? `${team} made ${esc(now)} the hosting agent on your open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))}. You're still on it as the secondary agent, so the access details you have still apply.`
      : `${team} moved your open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} to ${esc(now)}, who is hosting it now. You don't need to be there.`)
    : `${team} moved your open house request for ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} to ${esc(now)}.${swapped ? " You're still on it as the secondary agent." : " No action is needed."}`;
  const wrote = note ? `<div style="${P}margin:0 0 14px;padding:12px 16px;background:#F4F5F3;border-left:3px solid #9A7A3A;border-radius:4px;"><b>${esc(byName || "The team")} wrote:</b><br>${esc(note).replace(/\n/g, "<br>")}</div>` : "";
  const cal = !approved ? "" : swapped ? (google ? "Google Calendar has updated the event's guests. " : "The attached calendar invite updates the event. ")
    : google ? "Google Calendar has taken it off your calendar. " : "The attached file removes it from your calendar. ";
  return send({
    to: old.email, replyTo: TEAM_TO()[0],
    subject: approved ? `Update: ${now} is now hosting the open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`
      : `Update on your open house request: ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: para(`Hi ${esc(firstOf(old.name))},<br><br>${what}`) + wrote + para(`${cal}Reply to this email with any questions.`, 0),
    attachments: approved ? calendarFile(swapped ? req : { ...req, status: "cancelled", agent: old }, google) : undefined,
  });
};
// -> the secondary agent (unless that's the agent who was hosting, who has their own email) and the team, plus the team
// calendar, with the calendar invite's updated guests. `confirmed`: the new host was sent the confirmation.
export const sendHostChanged = (req, old, byName, { google = false, swapped = false, confirmed = false } = {}) => {
  const l = req.listing, esc = Handlebars.escapeExpression, sec = !swapped && req.secondary?.email ? req.secondary : null;
  return send({
    to: withCalendar([...(sec ? [sec.email] : []), ...TEAM_TO()]), replyTo: TEAM_TO()[0],
    subject: `Hosting agent changed: open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`${sec ? `Hi ${esc(firstOf(sec.name))},<br><br>` : ""}The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""} changed the hosting agent on the open house at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} from ${esc(old.name)} to ${esc(req.agent.name)}.${swapped ? ` ${esc(old.name)} stays on as the secondary agent.` : sec ? " You're still the secondary agent." : ""}${confirmed ? ` ${esc(firstOf(req.agent.name))} has been sent the confirmation with the access details.` : ""}<br><br>
      ${google ? "Google Calendar has updated the event's guests." : "The attached calendar invite updates the event."} Reply to this email with any questions.`),
    attachments: calendarFile(req, google),
  });
};

// Team withdrew a request before approving it (atRequest: because the agent asked) -> agent + team.
export const sendWithdrawn = (req, byName, atRequest) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  return send({
    to: [req.agent.email, ...TEAM_TO()], replyTo: TEAM_TO()[0],
    subject: `Withdrawn: open house request for ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`${esc(req.agent.name)}'s request for ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))} has been withdrawn${byName ? ` by ${esc(byName)}` : ""}${atRequest ? ", as they asked" : ""}. No action is needed.`),
  });
};

// Agent asked to cancel -> team, with a link to approve the cancellation or keep the open house.
export const sendCancelRequested = (req) => {
  const l = req.listing, esc = Handlebars.escapeExpression, c = req.cancelRequest;
  const link = `${site(req)}/respond/?id=${req.id}`;
  return send({
    to: TEAM_TO(), replyTo: req.agent.email,
    subject: `Cancellation request: ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`${esc(req.agent.name)} asked to cancel their ${req.status === "approved" ? "approved open house" : "open house request"} at ${esc(place(l))} (MLS# ${esc(req.mls)}) on ${esc(when(req.iso, req.from, req.to))}.<br><br>
      ${c.reason ? `<b>Reason:</b> ${esc(c.reason)}<br><br>` : ""}Nothing changes until someone on the team answers. <a href="${link}">Open the request</a> to approve the cancellation or keep the open house.`),
  });
};

// Team kept the open house after the agent asked to cancel -> agent.
export const sendCancelKept = (req, byName) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  return send({
    to: req.agent.email, replyTo: TEAM_TO()[0],
    subject: `Still on: open house at ${place(l)}, ${when(req.iso, req.from, req.to)}`,
    html: plain(`Hi ${esc((req.agent.name || "").split(" ")[0])},<br><br>The George &amp; Noonan team${byName ? ` (${esc(byName)})` : ""} kept your ${req.status === "approved" ? "open house" : "open house request"} at ${esc(place(l))} on ${esc(when(req.iso, req.from, req.to))}, so it hasn't been cancelled. Reply to this email to talk it through.`),
  });
};

// Something needs a person: MLS booking failed, needs a login, or stalled -> team.
export const sendTeamAlert = (req, headline, detail) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  const link = `${site(req)}/respond/?id=${req.id}`;
  return send({
    to: TEAM_TO(), replyTo: TEAM_TO()[0],
    subject: `Action needed: MLS ${headline} for ${place(l)}`,
    html: plain(`<b>MLS ${esc(headline)}</b> for the open house at ${esc(place(l))} (MLS# ${esc(req.mls)}), ${esc(when(req.iso, req.from, req.to))}, hosted by ${esc(req.agent.name)}.<br><br>
      ${esc(detail || "")}<br><br><a href="${link}">Open the request</a> to see the details and retry.`),
  });
};

// The team's Google calendar didn't take a change (gcal.mjs) -> team. `live`: the open house is on (it was being added,
// moved or its guests changed), so the agents' emails carry the calendar file instead; otherwise it was being removed.
export const sendCalendarAlert = (req, live, error, calendar) => {
  const l = req.listing, esc = Handlebars.escapeExpression;
  const link = `${site(req)}/respond/?id=${req.id}`;
  return send({
    to: TEAM_TO(), replyTo: TEAM_TO()[0],
    subject: `Action needed: calendar not updated for ${place(l)}`,
    html: plain(`<b>Google Calendar didn't ${live ? "update" : "remove"} the open house</b> at ${esc(place(l))}, ${esc(when(req.iso, req.from, req.to))}, hosted by ${esc(req.agent.name)}${req.secondary ? ` with ${esc(req.secondary.name)}` : ""}.<br><br>
      ${esc(error)}.<br><br>
      ${live ? `The agents' emails carry a calendar file instead, so they have it on their own calendars. Put it on ${esc(calendar)} by hand.` : `Take it off ${esc(calendar)} by hand.`}
      <a href="${site(req)}/admin/#settings/calendar">Settings &gt; Calendar</a> in the Admin Console checks the connection. <a href="${link}">Open the request</a>.`),
  });
};

// ---- feedback after the open house ----------------------------------------
// Asks the agent how it went as the open house ends (reminder: once more 3 hours after it ends, or when the team
// presses "Email a reminder") -> agent. Template 5, laid out like the Confirmed email.
export const sendFeedbackAsk = (req, reminder) =>
  send({
    to: req.agent.email, replyTo: TEAM_TO()[0],
    subject: `${reminder ? "Reminder: h" : "H"}ow did your open house at ${req.listing.addr} go?`,
    html: compile.feedbackRequest(fields(req, { is_reminder: !!reminder, feedback_url: `${site(req)}/feedback/?id=${req.id}` })),
  });

// Agent sent feedback -> team@georgeandnoonan.com (FEEDBACK_TO). Flagged for the broker: the subject says so.
export const sendFeedbackToTeam = (req) => {
  const l = req.listing, f = req.feedback, esc = Handlebars.escapeExpression;
  const para = (s) => esc(s).replace(/\n/g, "<br>");
  const interest = { lots: "Lots", some: "Some", little: "Little" }[f.interest] || f.interest;
  const price = { high: "Too high", right: "About right", value: "Good value", none: "Didn't come up" }[f.price] || "";
  const block = (label, text) => `<b>${label}</b><br>${text ? para(text) : "Nothing noted"}<br><br>`;
  const photos = (f.photos || []).length;
  return send({
    to: FEEDBACK_TO(), replyTo: req.agent.email,
    subject: `${f.brokerFlag ? "⚠ Flagged for broker: " : "Open house feedback: "}${l.addr}, ${dayMeta(req.iso).label} ${dayMeta(req.iso).date}`,
    html: plain(`${f.brokerFlag ? `<b style="color:#A12B2B;">⚠ ${esc(req.agent.name)} flagged this for the broker.</b><br><br>` : ""}
      <b>${esc(req.agent.name)}</b>${req.secondary ? ` (with ${esc(req.secondary.name)}, secondary agent)` : ""} hosted the open house at ${esc(l.addr)} (MLS# ${esc(req.mls)}) on ${esc(when(req.iso, req.from, req.to))}.<br><br>
      <b>Groups:</b> ${f.visitors}<br><b>Level of Interest:</b> ${esc(interest)}<br><b>Price:</b> ${esc(price)}<br><br>
      ${block("What guests liked", f.liked)}${block("What guests didn't like", f.disliked)}${f.forSeller ? block("Additional feedback", f.forSeller) : ""}
      <b>Notes for the team</b><br>${f.teamNotes ? para(f.teamNotes) : "None"}<br><br>
      ${photos ? `${photos} photo${photos === 1 ? "" : "s"} attached. See them in the Admin Console under Feedback.<br><br>` : ""}
      Reply to this email to reach ${esc((req.agent.name || "").split(" ")[0])}.`),
  });
};

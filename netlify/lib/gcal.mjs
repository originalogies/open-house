import crypto from "node:crypto";
import { chicagoToUtc } from "./time.mjs";
import { logEvent } from "./mls.mjs";
import { saveRequest } from "./requests.mjs";
import { isMlsNumber } from "./homes.mjs";
import { SITE, uidOf, sendCalendarAlert } from "./email.mjs";

// The team's shared Google calendar, "G&N Open Houses". Each approved open house still to come is an event on it, with
// the hosting agent and the secondary agent as guests: Google emails them the invitation, moves the event when the
// time changes, updates its guests when the secondary agent changes, and takes it off their calendars when it's
// cancelled. Off until GOOGLE_CALENDAR_KEY is set in Netlify: then the Confirmed, Updated and Cancelled emails carry
// no calendar file (an attached file would put the event on the agents' calendars a second time), unless Google
// Calendar didn't take the change, when they carry the file as before and the team is alerted.
//
// The portal signs in to Google with a service account that the synergyrealtors.com Google Workspace lets act as
// GOOGLE_CALENDAR_USER (domain-wide delegation, scope calendar.events), a user who can make changes to the calendar.
// A service account on its own can't invite guests.
//   GOOGLE_CALENDAR_KEY   the service account's JSON key file, its whole contents (or base64 of them)
//   GOOGLE_CALENDAR_USER  who it acts as; admin@synergyrealtors.com, who owns G&N Open Houses, by default
//   GOOGLE_CALENDAR_ID    another calendar to use; G&N Open Houses by default
export const GN_CALENDAR = { name: "G&N Open Houses", id: "c_0bdd009737b7995c9e77d70c961cb0b741ab40e4dbd1df4a6adc1df5123b8c6d@group.calendar.google.com" };
export const calendarId = () => String(process.env.GOOGLE_CALENDAR_ID || "").trim() || GN_CALENDAR.id;
export const calendarName = () => (calendarId() === GN_CALENDAR.id ? GN_CALENDAR.name : "the team calendar");
export const actingAs = () => String(process.env.GOOGLE_CALENDAR_USER || "").trim().toLowerCase() || "admin@synergyrealtors.com";
export const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const API = "https://www.googleapis.com/calendar/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

export class CalendarError extends Error {}

// The key as pasted into Netlify: the JSON file's contents, or base64 of them. null when it isn't set.
export function readKey() {
  let raw = String(process.env.GOOGLE_CALENDAR_KEY || "").trim();
  if (!raw) return null;
  if (!raw.startsWith("{")) raw = Buffer.from(raw, "base64").toString("utf8");
  try {
    const k = JSON.parse(raw);
    if (k?.client_email && k?.private_key) return k;
  } catch {}
  return { invalid: true };
}
export const calendarOn = () => !!readKey();

// A Google access token for the acting user, kept until a minute before it expires.
let cached = null;
async function accessToken() {
  const k = readKey();
  if (!k || k.invalid) throw new CalendarError("GOOGLE_CALENDAR_KEY in Netlify isn't a Google service account key. Paste the whole contents of the JSON key file");
  const sub = actingAs(), who = `${k.client_email}|${sub}`;
  if (cached?.who === who && cached.exp > Date.now() + 60_000) return cached.token;
  const now = Math.floor(Date.now() / 1000), part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: k.client_email, sub, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
  let sig;
  try { sig = crypto.sign("RSA-SHA256", Buffer.from(unsigned), String(k.private_key).replace(/\\n/g, "\n")).toString("base64url"); }
  catch { throw new CalendarError("The private key in GOOGLE_CALENDAR_KEY can't be read. Paste the whole contents of the JSON key file again"); }
  const res = await fetch(TOKEN_URL, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = j.error_description || j.error || `error ${res.status}`;
    throw new CalendarError(j.error === "unauthorized_client"
      ? `Google hasn't let the service account act as ${sub} yet. In admin.google.com > Security > Access and data control > API controls > Domain-wide delegation, add client ID ${k.client_id} with the scope ${SCOPE}`
      : j.error === "invalid_grant" ? `Google wouldn't sign in as ${sub} (${why}). GOOGLE_CALENDAR_USER must be a Google Workspace user`
      : `Google sign-in failed (${why})`);
  }
  cached = { who, token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cached.token;
}

async function gapi(method, path, { query, body } = {}) {
  const url = `${API}/calendars/${encodeURIComponent(calendarId())}${path}${query ? `?${new URLSearchParams(query)}` : ""}`;
  const res = await fetch(url, {
    method, headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data };
}
const fail = ({ status, data }, what) => {
  const why = data?.error?.message || `error ${status}`;
  return new CalendarError(status === 404 ? `${actingAs()} can't see the calendar ${calendarName()} (${why})`
    : status === 403 ? `Google turned down ${what} (${why}). ${actingAs()} needs "Make changes to events" on ${calendarName()}`
    : `Google Calendar couldn't ${what} (${why})`);
};

// The event for an open house: the address, its hours in Central time, the agents as guests. No access details: the
// calendar is shared, and guests can see the event.
const first = (name) => String(name || "").split(" ")[0];
export function eventFor(r) {
  const l = r.listing, people = [r.agent, r.secondary].filter((p) => p?.email);
  return {
    summary: `Open house: ${[l.addr, l.city].filter(Boolean).join(", ")} (${people.map((p) => first(p.name)).join(" & ")})`,
    location: `${l.addr}, ${l.city}, TX ${l.zip}`,
    description: [
      `Hosting agent: ${r.agent.name}${r.phone ? `, ${r.phone}` : ""}`,
      r.secondary?.email && `Secondary agent: ${r.secondary.name}`,
      isMlsNumber(r.mls) && `MLS# ${r.mls}`,
      "The access details are in the Confirmed email. Don't share them with visitors.",
      `Booked on the George & Noonan open house portal: ${SITE}`,
    ].filter(Boolean).join("\n"),
    start: { dateTime: chicagoToUtc(r.iso, r.from).toISOString(), timeZone: "America/Chicago" },
    end: { dateTime: chicagoToUtc(r.iso, r.to).toISOString(), timeZone: "America/Chicago" },
    attendees: people.map((p) => ({ email: p.email, displayName: p.name })),
    guestsCanInviteOthers: false,
    status: "confirmed",
    extendedProperties: { private: { openHouseRequest: r.id } },
  };
}

// The open house's event: by the id saved when the portal made it, else by its calendar UID, the same one the
// calendar files carry. Deleted events count, so one can come back.
async function findEvent(r) {
  if (r.calendar?.eventId && r.calendar.calendarId === calendarId()) {
    const got = await gapi("GET", `/events/${encodeURIComponent(r.calendar.eventId)}`);
    if (got.status === 200) return got.data;
    if (got.status !== 404 && got.status !== 410) throw fail(got, "find the event");
  }
  const list = await gapi("GET", "/events", { query: { iCalUID: uidOf(r), showDeleted: "true", maxResults: "5" } });
  if (list.status !== 200) throw fail(list, "find the event");
  return list.data?.items?.[0] || null;
}

async function upsert(r, notify) {
  const sendUpdates = notify ? "all" : "none", found = await findEvent(r), body = eventFor(r);
  const res = found
    ? await gapi("PUT", `/events/${encodeURIComponent(found.id)}`, { query: { sendUpdates }, body })
    : await gapi("POST", "/events", { query: { sendUpdates }, body: { ...body, iCalUID: uidOf(r) } });
  if (res.status !== 200) throw fail(res, found ? "update the event" : "add the event");
  r.calendar = { calendarId: calendarId(), eventId: res.data.id };
  await saveRequest(r);
  return found && found.status !== "cancelled" ? "updated" : "added";
}

async function remove(r, notify) {
  const found = await findEvent(r);
  if (!found || found.status === "cancelled") return "absent";
  const res = await gapi("DELETE", `/events/${encodeURIComponent(found.id)}`, { query: { sendUpdates: notify ? "all" : "none" } });
  if (![200, 204, 404, 410].includes(res.status)) throw fail(res, "remove the event");
  return "removed";
}

// Brings the calendar in line with the request after it's approved, its time or secondary agent changes, or it's
// cancelled. notify: Google emails the guests (false when the team turned email confirmations off for it).
// Returns null when the calendar is off or the open house has ended (it's left as it was), { ok: true, did } when
// Google Calendar has it right, and { ok: false, error } when it doesn't: that's noted in the request's history and
// the team is emailed, and the caller's email carries the calendar file instead.
export async function syncCalendar(r, { notify = true, by = null } = {}) {
  if (!calendarOn() || !["approved", "cancelled"].includes(r.status)) return null;
  if (Date.now() >= chicagoToUtc(r.iso, r.to).getTime()) return null;
  const live = r.status === "approved", cal = calendarName();
  try {
    const did = live ? await upsert(r, notify) : await remove(r, notify);
    const guests = [r.agent, r.secondary].filter((p) => p?.email).map((p) => p.name).join(" and ");
    const note = {
      added: `Added to ${cal}. ${notify ? `Google invited ${guests}` : "Nobody was emailed"}`,
      updated: `Updated on ${cal}${notify ? ". Google let the guests know" : ""}`,
      removed: `Removed from ${cal}${notify ? ". Google let the guests know" : ""}`,
      absent: `Wasn't on ${cal}, so there was nothing to remove`,
    }[did];
    await logEvent(r.id, "calendar", { note }, by);
    return { ok: true, did };
  } catch (e) {
    const error = e instanceof CalendarError ? e.message : `Google Calendar couldn't be reached (${e.message})`;
    console.error("calendar sync failed", r.id, error);
    await logEvent(r.id, "calendar_failed", { note: error }, by);
    await sendCalendarAlert(r, live, error, cal).catch((err) => console.error("calendar alert failed", err.message));
    return { ok: false, error };
  }
}

// Settings > Calendar: signs in and reads the calendar, changing nothing. { ok, name, access } or { ok: false, error }.
export async function checkCalendar() {
  if (!calendarOn()) return { ok: false, error: "GOOGLE_CALENDAR_KEY isn't set in Netlify" };
  try {
    const res = await gapi("GET", "/events", { query: { maxResults: "1" } });
    if (res.status !== 200) throw fail(res, "read the calendar");
    const access = res.data?.accessRole;
    if (!["writer", "owner"].includes(access)) throw new CalendarError(`${actingAs()} can only see ${res.data?.summary || calendarName()}. Give them "Make changes to events" on it`);
    return { ok: true, name: res.data?.summary || calendarName(), access };
  } catch (e) {
    return { ok: false, error: e instanceof CalendarError ? e.message : `Google Calendar couldn't be reached (${e.message})` };
  }
}

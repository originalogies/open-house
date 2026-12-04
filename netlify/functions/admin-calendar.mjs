import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { readKey, calendarName, actingAs, checkCalendar, SCOPE } from "../lib/gcal.mjs";

// GET  /api/admin/calendar -> Settings > Calendar: whether open houses go on the team's Google calendar (gcal.mjs),
//      which calendar, who the portal acts as, and the service account's address and client ID (both needed to set
//      it up; neither is a secret). Admin only, like the rest of Settings.
// POST /api/admin/calendar { action: "check" } -> signs in to Google and reads the calendar, changing nothing.
export default async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (!user.admin) return json(403, { error: "admin_only" });
  const key = readKey();
  if (req.method === "GET") {
    return json(200, {
      on: !!key, keyValid: !!key && !key.invalid, calendar: calendarName(), actingAs: actingAs(), scope: SCOPE,
      serviceAccount: key && !key.invalid ? key.client_email : null, clientId: key && !key.invalid ? String(key.client_id || "") : null,
    });
  }
  if (req.method !== "POST" || !sameOrigin(req)) return json(405, { error: "method_not_allowed" });
  const b = await req.json().catch(() => null);
  if (b?.action !== "check") return json(400, { error: "invalid_action" });
  if (!key) return json(409, { error: "off", message: "The calendar is off. Add GOOGLE_CALENDAR_KEY in Netlify first." });
  const r = await checkCalendar();
  return r.ok ? json(200, r) : json(502, { error: "calendar_failed", message: `${r.error}.` });
};
export const config = { path: "/api/admin/calendar" };

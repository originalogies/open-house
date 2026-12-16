import { json, currentUser, renewedSession } from "../lib/shared.mjs";
import { welcomeSeen } from "../lib/welcome.mjs";
import { getProfile, newsOf } from "../lib/profile.mjs";

// Every signed-in page asks this first, so it's where a sign-in is renewed back to 90 days (shared.mjs).
// Someone removed from the access list gets 401 here and isn't renewed.
// welcomeSeen: they've already seen "How it works", so the weekend page doesn't open it (lib/welcome.mjs).
// theme: the light or dark look they picked from the avatar menu, "auto" to follow the device (lib/profile.mjs).
// finderNews: "new" until they've closed the Open House Finder's one-time popup, then "seen", then "opened" once
//   they've been to the Finder (lib/profile.mjs NEWS; auth.js shows the popup and the menu's "New" tag).
// picture: their Google profile photo for the avatar, when Google sent one at their last sign-in (lib/profile.mjs).
// tables (team only): how they set up the Admin Console's table columns (admin/tables.js).
export default async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  const fresh = renewedSession(req);
  const [seen, profile] = await Promise.all([welcomeSeen(user.email), getProfile(user.email)]);
  return json(200, { ...user, welcomeSeen: seen, theme: profile.theme || "auto", finderNews: newsOf(profile, "finder"), picture: profile.picture || null, ...(user.team && { tables: profile.tables || {} }) }, fresh ? { "set-cookie": fresh } : {});
};
export const config = { path: "/api/me" };

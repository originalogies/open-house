import { json, currentUser, renewedSession } from "../lib/shared.mjs";
import { welcomeSeen } from "../lib/welcome.mjs";

// Every signed-in page asks this first, so it's where a sign-in is renewed back to 90 days (shared.mjs).
// Someone removed from the access list gets 401 here and isn't renewed.
// welcomeSeen: they've already seen "How it works", so the weekend page doesn't open it (lib/welcome.mjs).
export default async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  const fresh = renewedSession(req);
  return json(200, { ...user, welcomeSeen: await welcomeSeen(user.email) }, fresh ? { "set-cookie": fresh } : {});
};
export const config = { path: "/api/me" };

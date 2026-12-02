import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { markWelcomeSeen } from "../lib/welcome.mjs";

// The agent closed "How it works" on the weekend page: it won't open for them again (netlify/lib/welcome.mjs).
export default async (req) => {
  if (req.method !== "POST" || !sameOrigin(req)) return json(405, { error: "method_not_allowed" });
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  await markWelcomeSeen(user.email);
  return json(200, { ok: true });
};
export const config = { path: "/api/welcome" };

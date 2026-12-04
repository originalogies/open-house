import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { THEMES, setTheme } from "../lib/profile.mjs";

// POST /api/profile { theme: "light" | "dark" | "auto" }: the signed-in person picked a theme from their avatar
// menu (nav.js). It's saved on their account (netlify/lib/profile.mjs), and /api/me hands it back on every page.
export default async (req) => {
  if (req.method !== "POST" || !sameOrigin(req)) return json(405, { error: "method_not_allowed" });
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  const { theme } = await req.json().catch(() => ({}));
  if (!THEMES.includes(theme)) return json(400, { error: "bad_theme", themes: THEMES });
  const profile = await setTheme(user.email, theme);
  return json(200, { theme: profile.theme });
};
export const config = { path: "/api/profile" };

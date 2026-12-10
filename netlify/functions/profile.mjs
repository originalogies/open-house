import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { THEMES, setTheme, cleanTable, setTable, NEWS, setNews, newsOf } from "../lib/profile.mjs";

// The signed-in person's own settings, saved on their account (netlify/lib/profile.mjs); /api/me hands them
// back on every page.
// POST /api/profile { theme: "light" | "dark" | "auto" }: picked from their avatar menu (nav.js).
// POST /api/profile { table, hidden?, widths? } or { table, reset: true }: an Admin Console table's columns,
//   hidden from its Columns menu or dragged wider (admin/tables.js). Team only.
// POST /api/profile { news: "finder", stage: "seen" | "opened" }: they closed a new feature's one-time popup, or
//   opened the feature (portal/auth.js).
export default async (req) => {
  if (req.method !== "POST" || !sameOrigin(req)) return json(405, { error: "method_not_allowed" });
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  const body = await req.json().catch(() => ({}));
  if (body.table !== undefined) {
    if (!user.team) return json(403, { error: "team_only" });
    if (!/^[a-z0-9-]{1,40}$/.test(String(body.table))) return json(400, { error: "bad_table" });
    const settings = body.reset ? null : cleanTable(body);
    if (!body.reset && (!settings || !Object.keys(settings).length)) return json(400, { error: "bad_columns" });
    const profile = await setTable(user.email, body.table, settings);
    return json(200, { tables: profile.tables });
  }
  if (body.news !== undefined) {
    if (!Object.hasOwn(NEWS, String(body.news)) || !NEWS[body.news].includes(body.stage)) return json(400, { error: "bad_news" });
    return json(200, { news: body.news, stage: newsOf(await setNews(user.email, body.news, body.stage), body.news) });
  }
  if (!THEMES.includes(body.theme)) return json(400, { error: "bad_theme", themes: THEMES });
  const profile = await setTheme(user.email, body.theme);
  return json(200, { theme: profile.theme });
};
export const config = { path: "/api/profile" };

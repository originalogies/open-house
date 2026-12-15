import { json, currentUser } from "../lib/shared.mjs";
import { parseSearch, search, options, thisWeekend, PRIORITY_CITIES, MAX_DAYS } from "../lib/finder.mjs";
import { chicagoNow } from "../lib/time.mjs";
import { forVisitor } from "../lib/listings.mjs";

// Open House Finder API (netlify/lib/finder.mjs). Any signed-in agent who has signed the agreement may use it.
//   GET /api/finder?city=A|B&hood=..&from=..&to=..   the open houses that match (parseSearch has every filter)
//   GET /api/finder/options?city=A|B&from=..&to=..   the city and neighborhood choices for those dates
export default forVisitor(async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (user.mustSign) return json(403, { error: "agreement_required" });
  if (req.method !== "GET") return json(405, { error: "method_not_allowed" });

  const url = new URL(req.url), q = url.searchParams, today = chicagoNow().date;
  try {
    if (url.pathname.endsWith("/options")) {
      // Options are asked for before a city is picked, so they're read with the city optional.
      const s = parseSearch(new URLSearchParams({ ...Object.fromEntries(q), city: q.get("city") || PRIORITY_CITIES[0] }), today);
      if (s.error) return json(400, { error: "invalid_search", message: s.error });
      const cities = q.get("city") ? s.cities : [];
      return json(200, { from: s.from, to: s.to, weekend: thisWeekend(today), maxDays: MAX_DAYS, ...(await options({ cities, from: s.from, to: s.to, type: s.type })) });
    }
    const s = parseSearch(q, today);
    if (s.error) return json(400, { error: "invalid_search", message: s.error });
    return json(200, await search(s));
  } catch (e) {
    console.error("finder", e.message);
    return json(502, { error: "listings_unavailable", message: "The MLS feed didn't answer. Try again in a minute." });
  }
});
export const config = { path: ["/api/finder", "/api/finder/options"] };

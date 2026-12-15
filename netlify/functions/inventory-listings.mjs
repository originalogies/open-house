import { json, currentUser, sameOrigin } from "../lib/shared.mjs";
import { forVisitor, teamListings, getInfo, saveInfo, rawSample, probe, forgetRepliers, repliersCheckedAt, STANDARD_INSTR } from "../lib/listings.mjs";
import { currentWeek } from "../lib/settings.mjs";
import { DAY_KEYS } from "../lib/week.mjs";
import { chicagoNow } from "../lib/time.mjs";

// Inventory page API. GET lists every active listing for the two agents with the team's settings, and the ones off
// the MLS (offMls). Homes an admin archived are left out of `listings`; admins get them in `archived`.
// PUT { mls, offered, priority, days, instr[], access, vacant, offMarked, backOn, offMlsOk, archived } saves one
// listing; the last four are left as they were when not sent. archived (admins only): true archives the home, which
// also unpublishes it; false restores it. GET ?raw=1 shows one raw Repliers
// listing (no description) for checking field mapping. GET ?fresh=1 (the Refresh button) asks Repliers again now
// instead of using the server's copy from the last 5 minutes. GET ?since=<checkedAt the page last showed> asks again
// too when this server's copy is older than that: each function instance keeps its own copy, and the page shouldn't
// go back to older listings than it already showed.
export default forVisitor(async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (!user.team) return json(403, { error: "team_only" });
  const week = await currentWeek();

  if (req.method === "GET") {
    try {
      const q = new URL(req.url).searchParams;
      if (q.get("raw")) return json(200, { sample: await rawSample(), probe: await probe() });
      if (q.get("fresh") || Date.parse(q.get("since") || "") > repliersCheckedAt()) forgetRepliers();
      const d = await teamListings(week);
      return json(200, { week: { label: week.label, days: week.days }, closesLabel: week.closesLabel, standardInstr: STANDARD_INSTR, ...d,
        listings: d.listings.filter((l) => !l.archived), ...(user.admin && { archived: d.listings.filter((l) => l.archived) }) });
    } catch (e) { console.error(e.message); return json(502, { error: "listings_unavailable", message: e.message.slice(0, 200) }); }
  }

  if (req.method === "PUT") {
    if (!sameOrigin(req)) return json(403, { error: "bad_origin" });
    const b = await req.json().catch(() => null);
    if (!b || !/^[A-Za-z0-9]+$/.test(String(b.mls || ""))) return json(400, { error: "invalid_request" });
    if (b.archived !== undefined && !user.admin) return json(403, { error: "admin_only" });
    const cur = await getInfo(b.mls);
    const days = DAY_KEYS.filter((k) => (Array.isArray(b.days) ? b.days : cur.days).includes(k)); // any of Monday to Sunday, in week order
    const instr = (Array.isArray(b.instr) ? b.instr : cur.instr).map((s) => String(s).trim().slice(0, 300)).filter(Boolean).slice(0, 15);
    const access = String(b.access ?? cur.access).slice(0, 500);
    const today = chicagoNow().date;
    // Archived (admins only): kept as the date it was archived. An archived home can't be published.
    const archived = b.archived === true ? cur.archived || today : b.archived === false ? null : cur.archived || null;
    const priorityWeek = b.priority === true ? week.satIso : b.priority === false ? null : cur.priorityWeek;
    const offeredWeek = archived ? null : b.offered === true ? week.satIso : b.offered === false ? null : cur.offeredWeek;
    const vacant = typeof b.vacant === "boolean" ? b.vacant : !!cur.vacant;
    if (offeredWeek && !days.length) return json(400, { error: "no_days", message: "Pick at least one day to offer." });
    // Off the MLS (offState in listings.mjs). offMarked: the team's own mark, kept as the date it was first ticked.
    // backOn: when they expect it back on the market ("" or null clears it). A new mark drops a back-on date that has
    // already passed: it belonged to an earlier time off. offMlsOk: published anyway after the warning, this week only.
    const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
    const offMarked = b.offMarked === true ? cur.offMarked || today : b.offMarked === false ? null : cur.offMarked || null;
    let backOn = b.backOn === undefined ? cur.backOn || null : isDate(String(b.backOn)) ? String(b.backOn) : null;
    if (offMarked && !cur.offMarked && backOn && backOn <= today) backOn = null;
    const offMlsOkWeek = offeredWeek !== week.satIso ? null : b.offMlsOk === true ? week.satIso : b.offMlsOk === false ? null : cur.offMlsOkWeek || null;
    await saveInfo(b.mls, { offeredWeek, priorityWeek, days, instr, access, vacant, offMarked, backOn, offMlsOkWeek, archived });
    return json(200, { ok: true, archived });
  }
  return json(405, { error: "method_not_allowed" });
});
export const config = { path: "/api/inventory/listings" };

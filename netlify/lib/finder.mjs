// Open House Finder (/open-house-finder/): every open house on the MLS in the cities and neighborhoods an agent picks,
// not just George & Noonan's. Read-only, live from Repliers. The page is in open-house/portal/open-house-finder/.
import { repliers, normalize, BOARD_AGENT_IDS } from "./listings.mjs";
import { chicagoNow, addDays, fmtHour } from "./time.mjs";
import { weekSatOf, dayMeta } from "./week.mjs";
import { listRequests } from "./requests.mjs";
import { addressKey } from "./homes.mjs";

// The cities George & Noonan work in most, shown first in the city picker. Any NTREIS city can still be searched.
export const PRIORITY_CITIES = ["Southlake", "Colleyville", "Grapevine", "Keller", "Northlake", "Westlake", "Roanoke", "Trophy Club"];

export const MAX_DAYS = 31; // the longest date range one search covers
const MAX_PAGES = 5; // 500 listings; more than that and the agent is told to narrow the search
const NOT_RESIDENTIAL = /land|lot|farm|ranch|acre|commercial/i; // as in listings.mjs: Repliers' `class` can't be trusted
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const list = (v, max = 25) => [...new Set(String(v || "").split("|").map((s) => s.trim()).filter(Boolean))].slice(0, max);
const count = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

// Time of day, by when the open house starts (Central): morning before noon, afternoon noon to 5 PM, evening after.
export const TIMES = { morning: [0, 12], afternoon: [12, 17], evening: [17, 24] };

// This weekend: Friday to Sunday of the current week, starting today if Friday has passed. On a Monday to Thursday,
// the coming Friday to Sunday.
export function thisWeekend(today = chicagoNow().date) {
  const sat = weekSatOf(today), fri = addDays(sat, -1);
  return { from: fri > today ? fri : today, to: addDays(sat, 1) };
}

// The page's query string -> a checked search. Lists are separated by "|" (city and neighborhood names have commas).
//   city, hood            cities and neighborhoods (MLS subdivision names); at least one city is required
//   from, to              dates (YYYY-MM-DD), this weekend by default; never before today, at most MAX_DAYS
//   type                  sale | lease | both (default sale)
//   oh                    public | broker | both (default both)
//   time                  any of morning|afternoon|evening (default all)
//   minPrice, maxPrice, beds, baths
export function parseSearch(q, today = chicagoNow().date) {
  const cities = list(q.get("city"));
  if (!cities.length) return { error: "Pick at least one city." };
  const def = thisWeekend(today);
  let from = isDate(q.get("from")) ? q.get("from") : def.from;
  let to = isDate(q.get("to")) ? q.get("to") : def.to;
  if (from < today) from = today;
  if (to < from) to = from;
  if (to > addDays(from, MAX_DAYS - 1)) return { error: `Pick a date range of ${MAX_DAYS} days or fewer.` };
  const type = ["sale", "lease", "both"].includes(q.get("type")) ? q.get("type") : "sale";
  const oh = ["public", "broker", "both"].includes(q.get("oh")) ? q.get("oh") : "both";
  const times = list(q.get("time")).filter((t) => t in TIMES);
  return {
    cities, hoods: list(q.get("hood"), 50), from, to, type, oh, times: times.length ? times : Object.keys(TIMES),
    minPrice: count(q.get("minPrice")), maxPrice: count(q.get("maxPrice")), beds: count(q.get("beds")), baths: count(q.get("baths")),
  };
}

// The Repliers search for it. Repliers matches open house dates itself (min/maxOpenHouseDate); sessions() checks each
// one again, since a listing qualifies on any one of its open houses and the others come back too.
export function repliersQuery(s) {
  const q = new URLSearchParams({ status: "A", resultsPerPage: "100", minOpenHouseDate: s.from, maxOpenHouseDate: s.to, sortBy: "listPriceDesc" });
  if (s.type !== "both") q.set("type", s.type);
  for (const c of s.cities) q.append("city", c);
  for (const h of s.hoods) q.append("neighborhood", h);
  if (s.minPrice) q.set("minPrice", String(s.minPrice));
  if (s.maxPrice) q.set("maxPrice", String(s.maxPrice));
  if (s.beds) q.set("minBedrooms", String(s.beds));
  if (s.baths) q.set("minBaths", String(s.baths));
  return q;
}

// Public open houses and Broker (caravan / office tour) ones. Repliers sends the MLS's word.
const kindOf = (type) => (/broker|caravan|office|tour/i.test(String(type || "")) ? "broker" : "public");

// One listing's open houses that match the search, in Central time: [{ iso, from, to, kind }], where 13.5 is 1:30 PM.
// Deleted and cancelled entries are left out, as are ones already over today.
export function sessions(raw, s, now = new Date()) {
  const out = [];
  for (const o of Array.isArray(raw.openHouse) ? raw.openHouse : []) {
    if (/deleted|cancel/i.test(String(o.status || ""))) continue;
    const start = new Date(o.startTime), end = new Date(o.endTime);
    if (Number.isNaN(+start) || Number.isNaN(+end) || end <= start || end <= now) continue;
    const { date: iso, at: from } = chicagoNow(start);
    if (iso < s.from || iso > s.to) continue;
    const kind = kindOf(o.type);
    if (s.oh !== "both" && kind !== s.oh) continue;
    if (!s.times.some((t) => from >= TIMES[t][0] && from < TIMES[t][1])) continue;
    const to = from + (end - start) / 3600000;
    if (out.some((x) => x.iso === iso && x.from === from && x.to === to)) continue; // the MLS sometimes lists one twice
    out.push({ iso, from, to, kind });
  }
  return out.sort((a, b) => a.iso.localeCompare(b.iso) || a.from - b.from);
}

const isGN = (raw) => (raw.agents || []).some((a) => BOARD_AGENT_IDS.includes(String(a.boardAgentId || "").padStart(7, "0")));

// What the page shows for one listing, or null if it has no matching open house or isn't a home.
export function finderListing(raw, s, now) {
  if (NOT_RESIDENTIAL.test(String(raw.details?.propertyType || ""))) return null;
  const found = sessions(raw, s, now);
  if (!found.length) return null;
  const n = normalize(raw), agent = (raw.agents || [])[0];
  return {
    mls: n.mls, addr: n.addr, city: n.city, zip: n.zip, hood: raw.address?.neighborhood || "",
    lat: n.lat, lng: n.lng, price: n.price, bd: n.bd, ba: n.ba, sf: n.sf, img: n.img, dom: n.dom,
    lease: /lease/i.test(String(raw.type || "")), style: raw.details?.style || "",
    agent: agent?.name || "", office: raw.office?.brokerageName || agent?.brokerage?.name || "",
    gn: isGN(raw), sessions: found,
  };
}

// Who is hosting George & Noonan's open houses: each session of a G&N listing that an approved request covers gets
// host (the Synergy agent's name) and secondary (the secondary agent's name, or null). Names only, never emails.
// A request covers a session on the same listing and day whose hours overlap it. The listing is matched by MLS number,
// or by address for a request made on a home the team added by hand (its id isn't an MLS number). Changes the listings given.
export function addHosts(listings, requests) {
  const approved = requests.filter((r) => r.status === "approved" && r.agent?.name);
  for (const l of listings) {
    if (!l.gn) continue;
    for (const x of l.sessions) {
      const same = (r) => String(r.mls) === String(l.mls) || (!!r.listing?.addr && addressKey(r.listing.addr, r.listing.zip) === addressKey(l.addr, l.zip));
      const r = approved.find((r) => same(r) && r.iso === x.iso && r.from < x.to && x.from < r.to);
      if (r) { x.host = r.agent.name; x.secondary = r.secondary?.name || null; }
    }
  }
  return listings;
}

// ---- Repliers reads, cached for two minutes per search ------------------------------------------
const cache = new Map();
async function cached(key, read) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 2 * 60 * 1000) return hit.data;
  const data = await read();
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return data;
}

export async function search(s, now = new Date()) {
  const q = repliersQuery(s);
  const raw = await cached("s:" + q, async () => {
    const all = [];
    let pages = 1;
    for (let page = 1; page <= MAX_PAGES; page++) {
      q.set("pageNum", String(page));
      const d = await repliers(q);
      all.push(...(d.listings || []));
      pages = d.numPages || 1;
      if (page >= pages) break;
    }
    return { listings: all, truncated: pages > MAX_PAGES };
  });
  const byMls = new Map();
  for (const l of raw.listings) { const x = finderListing(l, s, now); if (x && !byMls.has(x.mls)) byMls.set(x.mls, x); }
  const listings = [...byMls.values()];
  // The requests are read only when a G&N listing is in the results; a failed read leaves the hosts off.
  if (listings.some((l) => l.gn)) addHosts(listings, await listRequests().catch(() => []));
  const days = [];
  for (let d = s.from; d <= s.to; d = addDays(d, 1)) days.push(dayMeta(d));
  return { search: s, days, listings, truncated: raw.truncated };
}

// Repliers' counts of a field's values, e.g. { "Southlake": 12 }. Read defensively: an unknown shape is no options.
const aggregate = (d, path) => path.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : null), d?.aggregates) || {};
const asOptions = (counts) => Object.entries(counts).filter(([name, n]) => name && name !== "null" && n > 0).map(([name, n]) => ({ name, n }));

// The picker's choices for a date range: every city with an open house (priority cities first, even with none) and,
// for the cities picked, their neighborhoods with one.
export async function options({ cities = [], from, to, type = "sale" }) {
  const base = { status: "A", listings: "false", minOpenHouseDate: from, maxOpenHouseDate: to };
  if (type !== "both") base.type = type;
  const cityQ = new URLSearchParams({ ...base, aggregates: "address.city" });
  const cityCounts = aggregate(await cached("c:" + cityQ, () => repliers(cityQ)), "address.city");
  const all = asOptions(cityCounts).sort((a, b) => a.name.localeCompare(b.name));
  const priority = PRIORITY_CITIES.map((name) => ({ name, n: cityCounts[name] || 0, priority: true }));
  const result = { cities: [...priority, ...all.filter((c) => !PRIORITY_CITIES.includes(c.name))], hoods: [] };
  if (cities.length) {
    const hoodQ = new URLSearchParams({ ...base, aggregates: "address.neighborhood" });
    for (const c of cities) hoodQ.append("city", c);
    result.hoods = asOptions(aggregate(await cached("h:" + hoodQ, () => repliers(hoodQ)), "address.neighborhood"))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return result;
}

// "1:00 PM to 4:00 PM" for a session, as the share text writes it.
export const sessionTime = (x) => `${fmtHour(x.from)} to ${fmtHour(x.to)}`;

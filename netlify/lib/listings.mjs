import { getStore } from "@netlify/blobs";
import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";
import { chicagoNow, chicagoToUtc, addDays } from "./time.mjs";
import { listHomes, asListing, linkSuggestions, photoUrl, addressKey } from "./homes.mjs";
import { readAll } from "./readall.mjs";

// ---- Repliers (read-only) -----------------------------------------------
const BASE = "https://api.repliers.io";
// MLS board agent IDs (NTREIS): Troy George 492946, Lucy Noonan 560617. Repliers stores them zero-padded
// to 7 digits ("0492946") and its `agent` filter accepts that form.
export const BOARD_AGENT_IDS = ["492946", "560617"].map((id) => id.padStart(7, "0"));

// Repliers' firewall blocks abusive traffic and rate-limits each visitor on their own, but only when every request
// made for someone's page load names them: X-Repliers-Forwarded-For with their IP address, never this server's (Repliers
// asked for it in Dec 2026; their report for Dec 8 to 14 had none). The site isn't behind Cloudflare's proxy (DNS only
// since Oct 23 2026), so there's no CF-Connecting-IP: Netlify gives the visitor's IP itself, as context.ip and in
// x-nf-client-connection-ip, which it sets and a browser can't. If the proxy is ever turned back on, every visitor
// would show as a Cloudflare address here.
// Requests made for no visitor (a scheduled job) send no IP and use REPLIERS_BACKGROUND_API_KEY when it's set, as
// Repliers asks; none call Repliers yet.
const visitor = new AsyncLocalStorage();

// The visitor's public IP address, or null (a local address in netlify dev, or none at all).
const LOCAL_IP = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1?$|f[cd]|fe[89ab])/i;
export function visitorIp(req, context) {
  const ip = String(context?.ip || req?.headers?.get("x-nf-client-connection-ip") || "").trim().replace(/^::ffff:(?=\d+\.)/i, "");
  return isIP(ip) && !LOCAL_IP.test(ip) ? ip : null;
}

// Wraps a function's handler so the Repliers calls it makes name the visitor. Every function that can reach Repliers
// uses it (test/repliers-visitor.test.mjs checks).
export const forVisitor = (handler) => (req, context) => visitor.run({ ip: visitorIp(req, context) }, () => handler(req, context));

function repliersHeaders() {
  const v = visitor.getStore();
  const key = (!v && process.env.REPLIERS_BACKGROUND_API_KEY) || process.env.REPLIERS_API_KEY;
  if (!key) throw new Error("REPLIERS_API_KEY is not set");
  return { "REPLIERS-API-KEY": key, accept: "application/json", ...(v?.ip && { "X-Repliers-Forwarded-For": v.ip }) };
}

export async function repliers(params) {
  const res = await fetch(`${BASE}/listings?${params}`, { headers: repliersHeaders() });
  if (!res.ok) throw new Error(`Repliers ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// Repliers' `class` is unreliable (single-family homes appear under CondoProperty), so filter on propertyType instead.
const NOT_RESIDENTIAL = /land|lot|farm|ranch|acre|commercial/i;
let cache = { at: 0, data: null };
let freshness = { at: 0, stamp: null };

// Every page of a Repliers search (up to 500 listings).
async function allPages(base) {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const q = new URLSearchParams(base);
    q.set("pageNum", String(page));
    const d = await repliers(q);
    all.push(...(d.listings || []));
    if (page >= (d.numPages || 1)) break;
  }
  return all;
}

// Active residential sale listings for the two agents (land and commercial excluded).
// Each one's standardStatus is read with a separate search for just that field: on Dec 7 2026 Repliers' full record
// for 510 Bandit Trail still said "Active" hours after the MLS took it off, while the field on its own said
// "Canceled" (every other listing read the same both ways). Without that search, the full record's value stands.
async function fetchRaw() {
  if (cache.data && Date.now() - cache.at < 5 * 60 * 1000) return cache.data;
  const base = new URLSearchParams({ status: "A", type: "sale", resultsPerPage: "100" });
  for (const id of BOARD_AGENT_IDS) base.append("agent", id);
  const statusOnly = new URLSearchParams(base);
  statusOnly.set("fields", "mlsNumber,standardStatus");
  const [all, statuses] = await Promise.all([allPages(base),
    allPages(statusOnly).catch((e) => { console.error("MLS statuses unavailable", e.message); return []; })]);
  const mlsStatus = new Map(statuses.filter((l) => l.standardStatus).map((l) => [String(l.mlsNumber), l.standardStatus]));
  for (const l of all) if (mlsStatus.has(String(l.mlsNumber))) l.standardStatus = mlsStatus.get(String(l.mlsNumber));
  const byMls = new Map(all.map((l) => [String(l.mlsNumber), l]));
  const data = [...byMls.values()].filter((l) => !NOT_RESIDENTIAL.test(String(l.details?.propertyType || "")));
  cache = { at: Date.now(), data };
  return data;
}

// ---- Homes taken off the MLS ----------------------------------------------
// MLS statuses (Repliers' standardStatus) for a listing taken off the market that isn't sold or under contract.
// A home taken temporarily off the market shows as Canceled (510 Bandit Trail, Dec 7 2026).
const OFF_STATUSES = new Set(["Canceled", "Withdrawn", "Expired", "Hold"]);
// How long a home stays on the Listings page after it leaves the MLS (unless it's back on sooner).
export const OFF_DAYS = 60;
const dateOf = (v) => String(v || "").slice(0, 10) || null;

// When and how a listing left the MLS: { since: "2026-12-07", status: "Canceled" }, or null while it's on the market.
// Repliers can go on calling a listing active (status "A") for a while after the MLS takes it off, but its
// standardStatus and unavailable date already say so.
export function offMarket(l) {
  const status = String(l.standardStatus || "");
  return OFF_STATUSES.has(status) ? { since: dateOf(l.timestamps?.unavailableDate || l.updatedOn), status } : null;
}

let offCache = { at: 0, data: null };
// The agents' listings that left the MLS in the last OFF_DAYS days (not the sold or pending ones), and which built-in
// homes (MANUAL) are off the MLS at all, so one that left long ago doesn't come back as if it were active.
async function fetchOff() {
  if (offCache.data && Date.now() - offCache.at < 5 * 60 * 1000) return offCache.data;
  const q = new URLSearchParams({ status: "U", type: "sale", resultsPerPage: "100", minUnavailableDate: addDays(chicagoNow().date, -OFF_DAYS) });
  for (const id of BOARD_AGENT_IDS) q.append("agent", id);
  const m = new URLSearchParams({ status: "U", resultsPerPage: "100", fields: "mlsNumber,status" });
  for (const x of MANUAL) m.append("mlsNumber", x.mls);
  const [recent, manual] = await Promise.all([repliers(q), repliers(m)]);
  const data = {
    listings: (recent.listings || []).filter((l) => l.status === "U" && offMarket(l) && !NOT_RESIDENTIAL.test(String(l.details?.propertyType || ""))),
    manualGone: new Set((manual.listings || []).filter((l) => l.status === "U").map((l) => String(l.mlsNumber))),
  };
  offCache = { at: Date.now(), data };
  return data;
}

// Whether a home counts as off the MLS, for the Listings page, the agent portal and the team's warnings:
//   { since, status, backOn }  the MLS shows it off (x.off, from offMarket), since that date
//   { marked, backOn }         the team ticked Off the MLS on that date (info.offMarked), e.g. before pulling it
//   null                       it's on the market
// backOn is the date the team expects it back on the market (info.backOn); one from an earlier time off is left out.
// The team's mark ends on its back-on date, or once the MLS has shown the home off since the mark and it's active
// again (x.lastOff: when the MLS last took it off). Homes the team added before they're on the MLS never count.
export function offState(x, info, today = chicagoNow().date) {
  const backOn = info.backOn || null;
  if (x.off) return { since: x.off.since, status: x.off.status, backOn: backOn && (!x.off.since || backOn > x.off.since) ? backOn : null };
  const marked = info.offMarked;
  if (!marked || x.n.teamAdded || (backOn && backOn <= today) || (x.lastOff && x.lastOff >= marked)) return null;
  return { marked, backOn: backOn && backOn > marked ? backOn : null };
}

// When a listing last changed on the MLS: an ISO time ("2026-10-28T05:13:31.000Z"), or just the date if Repliers
// sends no time. Repliers labels updatedOn as UTC, but it's the MLS's Central time: "2026-10-28T00:13:31.000-00:00"
// was 12:13 AM CT, and Repliers took it in at 05:46Z (`took`, its timestamps.repliersUpdatedOn). So it's read as
// Central, unless that would put the change after Repliers took it in (then the label was right).
export function mlsChangedAt(updatedOn, took) {
  const raw = String(updatedOn || ""), tookAt = Date.parse(took);
  if (raw.length <= 10 || Number.isNaN(Date.parse(raw))) return raw.slice(0, 10) || null;
  const [h, m, s] = raw.slice(11, 19).split(":").map(Number);
  const central = new Date(+chicagoToUtc(raw.slice(0, 10), h) + (m * 60 + s) * 1000);
  return (central <= tookAt || Number.isNaN(tookAt) ? central : new Date(raw)).toISOString();
}

// When the newest MLS change in Repliers was made, so a stale feed is obvious.
export async function feedUpdatedAt() {
  if (freshness.stamp && Date.now() - freshness.at < 5 * 60 * 1000) return freshness.stamp;
  const d = await repliers(new URLSearchParams({ status: "A", resultsPerPage: "1", sortBy: "updatedOnDesc", fields: "updatedOn,timestamps" }));
  const l = d.listings?.[0] || {};
  freshness = { at: Date.now(), stamp: mlsChangedAt(l.updatedOn, l.timestamps?.repliersUpdatedOn) };
  return freshness.stamp;
}

// The Listings page's Refresh: the next read asks Repliers again instead of reusing the copy from the last 5 minutes.
export const forgetRepliers = () => { cache = { at: 0, data: null }; offCache = { at: 0, data: null }; freshness = { at: 0, stamp: null }; };
// When this server's copy of the listings came from Repliers (ms; 0 if it has none). Each function instance keeps
// its own copy, so the page passes back the newest time it has shown, and an older copy is replaced (see
// inventory-listings.mjs).
export const repliersCheckedAt = () => cache.at;

// Amounts like "$1,295,000" or "6,331": digits only. Never use it for coordinates; it drops the minus sign.
const num = (v) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : 0; };
// Map coordinates keep their sign: Texas longitudes are negative (-97.18), and without the minus a
// home lands in western China.
const coord = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
// Bathrooms as the MLS writes them, full.half. Repliers sends the total and how many of those are half
// baths: 9 with 3 half is 6 full and 3 half, so 6.3. Without a usable half count, the total stands.
const baths = (d = {}) => {
  const total = num(d.numBathrooms), half = num(d.numBathroomsHalf);
  return half > 0 && half < 10 && half <= total ? ((total - half) * 10 + half) / 10 : total;
};

// Listings the MLS feed puts in the wrong place on the map, by MLS number: [latitude, longitude] of the right one.
//   21136267, 200 Murano Place, Southlake (Carillon Parc): the feed's point is 200 Miron Drive, about 2 miles away (a
//   look-alike street name). Murano Place is a new street with no house numbers mapped yet, so this is its middle.
const MAP_FIXES = { "21136267": [32.96428, -97.14955] };

export function normalize(l) {
  const a = l.address || {}, fix = MAP_FIXES[String(l.mlsNumber)];
  const street = [a.streetNumber, a.streetDirectionPrefix, a.streetName, a.streetSuffix, a.streetDirection].filter(Boolean).join(" ");
  return {
    mls: String(l.mlsNumber),
    addr: [street, a.unitNumber && `#${a.unitNumber}`].filter(Boolean).join(" "),
    city: a.city || "", zip: String(a.zip || "").slice(0, 5),
    lat: fix ? fix[0] : coord(l.map?.latitude), lng: fix ? fix[1] : coord(l.map?.longitude),
    price: num(l.listPrice), dom: Math.round(num(l.daysOnMarket ?? l.simpleDaysOnMarket)),
    bd: num(l.details?.numBedrooms), ba: baths(l.details), sf: Math.round(num(l.details?.sqft)),
    img: (l.images && l.images[0]) || "",
    gallery: (l.images || []).slice(0, GALLERY),
  };
}

// Photos agents can click through on a home's details: the cover and the next four.
export const GALLERY = 5;

// Open houses already on the MLS for one listing, as half-hour blocks in Central time: [{ iso, from, to }], where 13.5 is
// 1:30 PM. A time between half hours widens the block to the half hours around it.
// Entries look like { date, startTime: "2026-05-23T18:00:00.000-00:00" (UTC), endTime, type, status }.
// Deleted and cancelled entries are ignored.
export function openHouseEntries(raw) {
  const out = [];
  for (const o of Array.isArray(raw.openHouse) ? raw.openHouse : []) {
    if (/deleted|cancel/i.test(String(o.status || ""))) continue;
    const start = new Date(o.startTime), end = new Date(o.endTime);
    if (Number.isNaN(+start) || Number.isNaN(+end) || end <= start) continue;
    const { date, at } = chicagoNow(start);
    out.push({ iso: date, from: Math.floor(at * 2) / 2, to: Math.ceil((at + (end - start) / 3600000) * 2) / 2 });
  }
  return out;
}

// The same, limited to the week being offered and keyed by day ("mon" .. "sun"). Repliers is read-only for us.
export function openHouseBlocks(raw, week) {
  return openHouseEntries(raw).flatMap(({ iso, from, to }) => {
    const day = Object.keys(week.days).find((k) => week.days[k].iso === iso);
    return day ? [{ day, from, to }] : [];
  });
}

// Open houses on the MLS for one listing, any date. Throws if Repliers can't be reached.
export async function mlsOpenHouses(mls) {
  const raw = (await fetchRaw()).find((l) => String(l.mlsNumber) === String(mls));
  return raw ? openHouseEntries(raw) : [];
}

// ---- Team-managed details (not in MLS data) ------------------------------
const infoStore = () => getStore({ name: "open-house-listing-info", consistency: "strong" }); // publishing shows on the portal at once
// vacant: no one lives in the home (no occupants). Shown to agents as a "Vacant" tag.
// Off the MLS (see offState): offMarked, the date the team marked it off; backOn, the date they expect it back;
// offMlsOkWeek, the week they published it anyway after the warning (agents see it only then).
// archived: the date an admin archived it. An archived home is left off the Listings page (admins find it under
// Archived and can restore it) and agents don't see it; its other settings are kept for when it's restored.
const blank = { offeredWeek: null, priorityWeek: null, days: ["sat", "sun"], instr: [], access: "", vacant: false, offMarked: null, backOn: null, offMlsOkWeek: null, archived: null };

export const getInfo = async (mls) => ({ ...blank, ...((await infoStore().get(`mls/${mls}`, { type: "json" }).catch(() => null)) || {}) });
export const saveInfo = (mls, info) => infoStore().setJSON(`mls/${mls}`, info);

// Every listing's stored team settings ("mls/<MLS# or home id>"), read in one go so it can run alongside the catalog.
const storedInfo = async () => new Map((await readAll(infoStore(), "open-house-listing-info", "mls/")).map(([k, v]) => [k.slice(4), v]));
const infoFor = (mlsList, stored) => Object.fromEntries(mlsList.map((m) => [m, { ...blank, ...(stored.get(m) || {}) }]));

// Homes that always appear, even if Repliers doesn't return them. Live Repliers data wins when present.
const MANUAL = [
  { mls: "21297798", addr: "2006 Nighthawk Court", city: "Westlake", zip: "76262", lat: 32.978088, lng: -97.18720096, price: 5950000, dom: 50, bd: 4, ba: 4.2, sf: 6331, img: "ntreismls/IMG-21297798_0.jpg" },
  { mls: "21372196", addr: "6900 Rockingham Court", city: "Colleyville", zip: "76034", lat: 32.908375, lng: -97.157547, price: 4350000, dom: 13, bd: 6, ba: 6.3, sf: 10026, img: "ntreismls/IMG-21372196_4446441738281566696.jpg" },
  { mls: "21332907", addr: "69 Cortes Drive", city: "Westlake", zip: "76262", lat: 32.983337, lng: -97.18004802, price: 1297000, dom: 32, bd: 3, ba: 3.1, sf: 2038, img: "ntreismls/IMG-21332907_4446676996495488826.jpg" },
  { mls: "21346883", addr: "441 Watermere Drive", city: "Southlake", zip: "76092", lat: 32.929991, lng: -97.193693, price: 629000, dom: 28, bd: 2, ba: 2.1, sf: 2109, img: "ntreismls/IMG-21346883_4444455829925220134.jpg" },
];

async function catalog(week) {
  let warning = null;
  const failed = (e) => { console.error(e.message); warning ||= e.message.slice(0, 300); };
  // Repliers (active listings, and those recently taken off the MLS) and the team-added homes (those not linked to
  // an MLS listing yet; see homes.mjs) load together.
  const [raw, off, homes] = await Promise.all([
    fetchRaw().catch((e) => { failed(e); return []; }),
    fetchOff().catch((e) => { failed(e); return { listings: [], manualGone: new Set() }; }),
    listHomes().then((all) => all.filter((h) => !h.linkedMls)).catch((e) => { console.error("team-added homes unavailable", e.message); return []; }),
  ]);
  // openHouses: the offered week's open houses on the MLS, by day; entries: all of them, any date.
  // off: how the MLS took it off (offMarket), or null; lastOff: the last date the MLS took it off, if ever.
  const list = raw.map((l) => ({ n: normalize(l), openHouses: openHouseBlocks(l, week), entries: openHouseEntries(l), off: offMarket(l), lastOff: dateOf(l.timestamps?.unavailableDate) }));
  for (const l of off.listings) if (!list.some((x) => x.n.mls === String(l.mlsNumber))) list.push({ n: normalize(l), openHouses: [], entries: [], off: offMarket(l) });
  for (const m of MANUAL) if (!list.some((x) => x.n.mls === m.mls) && !off.manualGone.has(m.mls)) list.push({ n: m, openHouses: [], entries: [] });
  for (const h of homes) list.push({ n: asListing(h), openHouses: [], entries: [], home: h });
  return { list, warning };
}

// The homes on the market now, the same ones the Listings page shows (MLS listings and team-added homes) except
// those the MLS shows off the market, by address and by MLS number: the Feedback tab's Active filter (markActive in
// feedback.mjs). With a warning, Repliers couldn't be reached, so the MLS listings among them are unknown. img has
// each one's photo under both its address and its MLS number, for homes whose open houses saved none (history
// imported from the calendar).
export async function currentHomes(week) {
  const { list: all, warning } = await catalog(week);
  const list = all.filter((x) => !x.off);
  const key = (n) => addressKey(n.addr, n.zip);
  const img = new Map(list.filter((x) => x.n.img).flatMap((x) => [[key(x.n), x.n.img], [x.n.mls, x.n.img]]));
  return { keys: new Set(list.map((x) => key(x.n))), mls: new Set(list.map((x) => x.n.mls)), img, warning };
}

// MLS listings on the market (Repliers plus the built-in ones), for linking a team-added home.
export const mlsListings = async (week) => (await catalog(week)).list.filter((x) => !x.n.teamAdded && !x.off).map((x) => x.n);

// How a listing's stored team settings read for a given week. Publishing and Priority are per week;
// days (any of Monday to Sunday), instructions, access details and Vacant stay with the home from week to week.
// offMlsOk: published this week after the warning that it's off the MLS; backOn: when the team expects it back on.
export const teamView = (i, week) => ({ offered: i.offeredWeek === week.satIso, priority: i.priorityWeek === week.satIso, days: i.days, instr: i.instr, access: i.access, vacant: !!i.vacant,
  offMlsOk: !!i.offMlsOkWeek && i.offMlsOkWeek === week.satIso, backOn: i.backOn || null });

// Agents see a home that's off the MLS only when the team published it anyway, after the warning, for this week.
const agentsSee = (state, i, week) => !state || i.offMlsOkWeek === week.satIso;

// Listings the team has offered for the current week. Never includes access details.
export async function offeredListings(week) {
  const [{ list }, stored] = await Promise.all([catalog(week), storedInfo()]);
  const info = infoFor(list.map((x) => x.n.mls), stored), today = chicagoNow().date;
  return list.map((x) => ({ x, i: info[x.n.mls], off: offState(x, info[x.n.mls], today) }))
    .filter(({ i, off }) => i.offeredWeek === week.satIso && !i.archived && agentsSee(off, i, week))
    .map(({ x, i, off }) => ({ ...x.n, priority: i.priorityWeek === week.satIso, days: i.days, instr: i.instr, vacant: !!i.vacant, offMls: !!off, external: x.openHouses }))
    .sort((a, b) => Number(b.priority) - Number(a.priority) || b.price - a.price); // Priority first, then highest price first
}

// Every home the team can add a request for (team-new-request.mjs): MLS listings and team-added homes, with whether
// it's published this week, the days the seller allows, its open houses already on the MLS, any date, and whether
// it's off the MLS (offState). Published homes come first. Never includes access details.
export async function bookableHomes(week) {
  const [{ list, warning }, stored] = await Promise.all([catalog(week), storedInfo()]);
  const info = infoFor(list.map((x) => x.n.mls), stored), today = chicagoNow().date;
  const homes = list.map((x) => ({ ...x.n, offered: info[x.n.mls].offeredWeek === week.satIso, days: info[x.n.mls].days, mlsOpenHouses: x.entries, offMls: offState(x, info[x.n.mls], today) }))
    .sort((a, b) => Number(b.offered) - Number(a.offered) || a.addr.localeCompare(b.addr));
  return { homes, warning };
}

// The homes off the MLS (offState), by MLS number (or team-added home id): the Requests tab flags open houses booked
// at them, and a request's page warns before approving one.
export async function offMlsHomes(week) {
  const [{ list }, stored] = await Promise.all([catalog(week), storedInfo()]);
  const info = infoFor(list.map((x) => x.n.mls), stored), today = chicagoNow().date;
  return new Map(list.map((x) => [x.n.mls, offState(x, info[x.n.mls], today)]).filter(([, s]) => s));
}

// Every home for the Listings page, the archived ones too (archived: the date); inventory-listings.mjs sets those
// apart.
export async function teamListings(week) {
  const [{ list, warning }, stored, updatedAt] = await Promise.all([catalog(week), storedInfo(), feedUpdatedAt().catch(() => null)]);
  const info = infoFor(list.map((x) => x.n.mls), stored), today = chicagoNow().date;
  const mls = list.filter((x) => !x.n.teamAdded && !x.off).map((x) => x.n);
  return {
    warning,
    // The newest MLS change Repliers has taken in: the date (Central) for the out-of-date warning, and the time for
    // "Repliers has MLS changes up to ...".
    feedUpdatedOn: updatedAt ? (updatedAt.length > 10 ? chicagoNow(new Date(updatedAt)).date : updatedAt) : null,
    feedUpdatedAt: updatedAt,
    // When these listings were fetched from Repliers, for "Checked at ..." (none if Repliers couldn't be reached).
    checkedAt: !warning && cache.at ? new Date(cache.at).toISOString() : null,
    // Homes off the MLS (offMls, from offState) come after the ones on the market; Priority homes first in each.
    listings: list.map((x) => ({
      ...x.n, ...teamView(info[x.n.mls], week), openHouses: x.openHouses, offMls: offState(x, info[x.n.mls], today), archived: info[x.n.mls].archived || null,
      // Team-added homes: their photos, and MLS listings at the same address to link to.
      ...(x.home && { photos: x.home.photos.map((p) => ({ id: p, url: photoUrl(x.home.id, p) })), suggestions: linkSuggestions(x.home, mls).map((l) => l.mls) }),
    })).sort((a, b) => Number(!!a.offMls) - Number(!!b.offMls) || Number(b.priority) - Number(a.priority)),
    mlsChoices: mls.map((l) => ({ mls: l.mls, addr: l.addr, city: l.city })),
  };
}

// Diagnostic for the inventory page: what Repliers returns for the two agents and how fresh the data is.
export async function probe() {
  const out = { agentIds: BOARD_AGENT_IDS };
  const q = (extra) => { const p = new URLSearchParams({ resultsPerPage: "1", ...extra }); for (const id of BOARD_AGENT_IDS) p.append("agent", id); return p; };
  try {
    out.activeResidentialSale = (await fetchRaw()).length; // same filter the site uses
    out.activeAnyClass = (await repliers(q({ status: "A" }))).count;
    const inactive = await repliers((() => { const p = q({}); p.append("status", "A"); p.append("status", "U"); return p; })());
    out.activeAndInactive = inactive.count;
    out.feedUpdatedAt = await feedUpdatedAt();
  } catch (e) { out.error = e.message; }
  return out;
}

// Admin /listings test page: up to 10 active Southlake homes for sale from Repliers, no agent filter, plus single-listing detail.
// Repliers' `class` is unreliable (single-family homes appear under CondoProperty), so homes are picked by property type and style instead.
export const TEST_CITY = "Southlake";
const NOT_A_HOME = /land|lot|farm|ranch|acre|condo|town ?(home|house)|duplex|multi|commercial|lease/i;

export async function testListings() {
  const homes = [];
  for (let page = 1; page <= 5 && homes.length < 10; page++) {
    const d = await repliers(new URLSearchParams({ status: "A", type: "sale", city: TEST_CITY, resultsPerPage: "100", pageNum: String(page) }));
    for (const l of d.listings || []) {
      if (/^residential$/i.test(l.details?.propertyType || "") && !NOT_A_HOME.test(l.details?.style || "")) homes.push(l);
    }
    if (page >= (d.numPages || 1)) break;
  }
  return homes.slice(0, 10).map((l) => ({ ...normalize(l), type: l.details?.style || "", class: l.class || "" }));
}

export async function listingDetail(mls) {
  const res = await fetch(`${BASE}/listings/${encodeURIComponent(mls)}`, { headers: repliersHeaders() });
  if (!res.ok) throw new Error(`Repliers ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

export const rawSample = async () => {
  const [first] = await fetchRaw();
  if (!first) return null;
  const { details, ...rest } = first;
  const { description, ...d } = details || {};
  return { ...rest, details: d };
};

// Instructions every home gets after its own (on the agent portal and in the Confirmed and Reminder emails).
export const STANDARD_INSTR = ["Please text the George & Noonan Team once you enter the home and when you leave."];
export const agentInstructions = (instr = []) => [...instr, ...STANDARD_INSTR];

// gallery: up to GALLERY photos, the cover first (built-in listings have only their cover).
export const publicListing = (l) => ({ mls: l.mls, addr: l.addr, city: l.city, zip: l.zip, lat: l.lat, lng: l.lng, price: l.price, dom: l.dom, bd: l.bd, ba: l.ba, sf: l.sf, img: l.img,
  gallery: (l.gallery?.length ? l.gallery : [l.img]).filter(Boolean).slice(0, GALLERY), days: l.days, instr: agentInstructions(l.instr), priority: !!l.priority, vacant: !!l.vacant, teamAdded: !!l.teamAdded,
  offMls: !!l.offMls }); // off the MLS, published anyway: agents see a "Not on the MLS" tag

// Snapshot stored on each request so emails and reminders keep working if the listing changes.
export const snapshot = (l) => ({ mls: l.mls, addr: l.addr, city: l.city, zip: l.zip, lat: l.lat, lng: l.lng, price: l.price, img: l.img, ...(l.teamAdded && { teamAdded: true }) });

import { getStore } from "@netlify/blobs";

// ---- Each person's own settings ----------------------------------------------------------------
// Kept on their account, not the browser, so they follow them to every phone and computer and through
// signing out. One record per person who has changed one, "profile/<email>": { theme, tables, updatedAt }.
//   theme: "light" or "dark", picked from the avatar menu (nav.js); "auto" (or no record) follows the device.
//   tables: the Admin Console's tables as they set them up (admin/tables.js), by table:
//     { "<table>": { hidden: ["<column>", ...], widths: { "<column>": <px> } } }
//   news: how far they've got with each one-time announcement of a new feature (NEWS below), e.g. { finder: "seen" }.
//   picture: their Google profile photo, saved each time they sign in (setPicture below), for their avatar (nav.js).

export const THEMES = ["light", "dark", "auto"];

const store = () => getStore({ name: "open-house-profiles", consistency: "strong" });
const key = (email) => `profile/${String(email).toLowerCase()}`;

export const getProfile = async (email) => (await store().get(key(email), { type: "json" }).catch(() => null)) || {};

export async function setTheme(email, theme, now = Date.now()) {
  if (!THEMES.includes(theme)) throw new Error(`unknown theme: ${theme}`);
  const profile = { ...(await getProfile(email)), theme, updatedAt: new Date(now).toISOString() };
  await store().setJSON(key(email), profile);
  return profile;
}

// Their Google profile photo, from the "picture" in the sign-in Google sends (auth-google.mjs). Only Google's own
// photo addresses are kept. Google sends a 96px photo; the avatar is up to 44px, so it asks for 160px to stay sharp
// on phone screens. Without a photo of their own, Google sends a letter it made for them, which is kept too.
export function cleanPicture(url) {
  let u;
  try { u = new URL(String(url || "")); } catch { return null; }
  if (u.protocol !== "https:" || !/(^|\.)googleusercontent\.com$/.test(u.hostname) || u.href.length > 1000) return null;
  return u.href.replace(/=s\d+-c$/, "=s160-c");
}

// Saved on each sign-in, so a new photo shows up the next time they sign in; one Google didn't send is cleared.
// Writes only when it changed. Returns the profile.
export async function setPicture(email, url, now = Date.now()) {
  const picture = cleanPicture(url);
  const cur = await getProfile(email);
  if ((cur.picture || null) === picture) return cur;
  const { picture: _old, ...rest } = cur;
  const profile = { ...rest, ...(picture && { picture }), updatedAt: new Date(now).toISOString() };
  await store().setJSON(key(email), profile);
  return profile;
}

// One-time announcements of new features (portal/auth.js shows them). Each has stages in order; no record is "new".
//   finder (the Open House Finder, portal/finder-news.js): "seen" once its popup has been closed, which ends the
//   popup for good; "opened" once they've been to the Finder, which also ends the "New" tag on its menu link.
export const NEWS = { finder: ["seen", "opened"] };
export const newsOf = (profile, id) => (NEWS[id].includes(profile.news?.[id]) ? profile.news[id] : "new");
// Moves one announcement on to a stage. It never goes back: "seen" after "opened" stays "opened".
export async function setNews(email, id, stage, now = Date.now()) {
  if (!NEWS[id]?.includes(stage)) throw new Error(`unknown news: ${id} ${stage}`);
  const cur = await getProfile(email);
  if (NEWS[id].indexOf(cur.news?.[id]) >= NEWS[id].indexOf(stage)) return cur;
  const profile = { ...cur, news: { ...(cur.news || {}), [id]: stage }, updatedAt: new Date(now).toISOString() };
  await store().setJSON(key(email), profile);
  return profile;
}

// One table's columns: which are hidden and how wide each was dragged. Names are the column headings.
const NAME = /^[\p{L}\p{N} &/'().#-]{1,60}$/u;
export function cleanTable({ hidden, widths } = {}) {
  const out = {};
  if (hidden !== undefined) {
    if (!Array.isArray(hidden) || hidden.length > 40 || !hidden.every((h) => typeof h === "string" && NAME.test(h))) return null;
    out.hidden = [...new Set(hidden)];
  }
  if (widths !== undefined) {
    const entries = widths && typeof widths === "object" && !Array.isArray(widths) ? Object.entries(widths) : null;
    if (!entries || entries.length > 40 || !entries.every(([k, v]) => NAME.test(k) && Number.isFinite(v) && v >= 40 && v <= 2000)) return null;
    out.widths = Object.fromEntries(entries.map(([k, v]) => [k, Math.round(v)]));
  }
  return out;
}

// Saves one table's settings (null clears them) and returns the profile.
export async function setTable(email, table, settings, now = Date.now()) {
  if (!/^[a-z0-9-]{1,40}$/.test(String(table))) throw new Error(`bad table: ${table}`);
  const cur = await getProfile(email);
  const tables = { ...(cur.tables || {}) };
  if (settings) tables[table] = { ...(tables[table] || {}), ...settings }; else delete tables[table];
  const profile = { ...cur, tables, updatedAt: new Date(now).toISOString() };
  await store().setJSON(key(email), profile);
  return profile;
}

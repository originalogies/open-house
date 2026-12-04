import { getStore } from "@netlify/blobs";

// ---- Each person's own settings ----------------------------------------------------------------
// Kept on their account, not the browser, so they follow them to every phone and computer and through
// signing out. One record per person who has changed one, "profile/<email>": { theme, tables, updatedAt }.
//   theme: "light" or "dark", picked from the avatar menu (nav.js); "auto" (or no record) follows the device.
//   tables: the Admin Console's tables as they set them up (admin/tables.js), by table:
//     { "<table>": { hidden: ["<column>", ...], widths: { "<column>": <px> } } }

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

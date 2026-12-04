import { getStore } from "@netlify/blobs";

// ---- Each person's own settings ----------------------------------------------------------------
// Kept on their account, not the browser, so they follow them to every phone and computer and through
// signing out. One record per person who has changed one, "profile/<email>": { theme, updatedAt }.
//   theme: "light" or "dark", picked from the avatar menu (nav.js); "auto" (or no record) follows the device.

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

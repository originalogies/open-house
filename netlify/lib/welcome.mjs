import { getStore } from "@netlify/blobs";

// ---- "How it works" welcome -------------------------------------------------
// The weekend page opens "How it works", with its short film, the first time an agent signs in, and never
// again for that agent on any phone or computer. One record per agent who has seen it, "seen/<email>": { at }.

const store = () => getStore({ name: "open-house-welcome", consistency: "strong" });
const key = (email) => `seen/${String(email).toLowerCase()}`;

export const welcomeSeen = async (email) => !!(await store().get(key(email)).catch(() => null));
export const markWelcomeSeen = (email, now = Date.now()) => store().setJSON(key(email), { at: new Date(now).toISOString() });

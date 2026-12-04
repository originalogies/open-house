// Agent status on the Admin Console's Agents page, set by hand by an admin: Active (the default), Past (left
// George & Noonan) or Not an agent (someone added for an open house who isn't one of our agents). It only sorts
// and filters the Agents page; access is separate (Revoke, shared.mjs).
// Stored as one blob beside the access list, { "<email>": "past" | "not_agent" }; Active people have no entry.

export const STATUSES = { active: "Active", past: "Past", not_agent: "Not an agent" };

const store = async () => {
  const { getStore } = await import("@netlify/blobs");
  return getStore({ name: "open-house", consistency: "strong" });
};

export async function getStatuses() {
  const v = await (await store()).get("agent-status", { type: "json" }).catch(() => null);
  return v && typeof v === "object" ? v : {};
}

// Sets one person's status and returns everyone's.
export async function setStatus(email, status) {
  if (!STATUSES[status]) throw new Error(`unknown status: ${status}`);
  const s = await store();
  const all = { ...(await getStatuses()) };
  const key = String(email).trim().toLowerCase();
  if (status === "active") delete all[key]; else all[key] = status;
  await s.setJSON("agent-status", all);
  return all;
}

import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";
import { adminEmails, parseList, normalizeEmail } from "./shared.mjs";
import { dayMeta } from "./week.mjs";
import { fmtRange } from "./time.mjs";
import { feedbackOpen } from "./feedback.mjs";
import { readAll } from "./readall.mjs";

// Strong reads: a decision or a new request shows everywhere at once (the default can serve a copy up to a minute old).
const store = () => getStore({ name: "open-house-requests", consistency: "strong" });

export const newId = () => crypto.randomBytes(16).toString("hex");
export const overlaps = (a, b) => a.mls === b.mls && a.iso === b.iso && a.from < b.to && b.from < a.to;

// The time is spoken for: approved, being approved with the AI agent (still waiting until the AI agent
// reports it's on the MLS; see respond.mjs), or added by the team for an agent and still waiting for a
// decision (r.addedBy; team-new-request.mjs). Nobody else can request or be approved for those hours.
export const holdsSlot = (r) => r.status === "approved" || (r.status === "pending" && (!!r.approving || !!r.addedBy));

// An agent's open requests: waiting or approved, for open houses that haven't happened yet (today counts).
// Past open houses, including the history imported from the G&N calendar, don't count toward the limit.
export const openRequestsOf = (all, email, today) =>
  all.filter((r) => r.agent?.email === email && (r.status === "pending" || r.status === "approved") && r.iso >= today);

// Team members who may approve: admins plus optional TEAM_EMAILS.
export const isTeam = (email) => [...adminEmails(), ...parseList(process.env.TEAM_EMAILS)].includes(String(email).toLowerCase());

export const listRequests = async () => (await readAll(store(), "open-house-requests", "req/")).map(([, r]) => r);
// ---- the secondary agent ---------------------------------------------------------------------------------------
// An open house can have a secondary agent, who hosts it with the agent who asked for it: r.secondary = { email, name }
// (requests made before Dec 2026 have none). The secondary agent gets the Confirmed, Reminder, Updated and Cancelled
// emails and is on the calendar invite (email.mjs), and sees the open house on My Requests, but the feedback is the
// hosting agent's to send, and only the hosting agent can ask to cancel. Reports count both (the Admin Console).
export const isHost = (r, email) => String(r.agent?.email || "").toLowerCase() === String(email || "").toLowerCase();
export const isSecondary = (r, email) => !!r.secondary?.email && r.secondary.email === String(email || "").toLowerCase();

// Checks the secondary agent sent with a request. `b` is { email, name } or empty for none. Agents pick from the
// directory (activeAgentDirectory), whose name is used; the team may type anyone (`directory` null), name and email.
// Returns { secondary } (null for none) or { error }.
export function cleanSecondary(b, hostEmail, directory = null) {
  if (!b || (!b.email && !b.name)) return { secondary: null };
  const email = normalizeEmail(b.email);
  const listed = email && directory?.find((a) => a.email === email);
  if (directory && !listed) return { error: "Choose the secondary agent from the list." };
  const name = listed ? listed.name : String(b.name || "").trim().slice(0, 80);
  if (!email || !name) return { error: "Enter the secondary agent's name and email." };
  if (email === String(hostEmail || "").toLowerCase()) return { error: "The secondary agent can't be the agent hosting it." };
  return { secondary: { email, name } };
}

// Checks the agent the team puts in as host instead (setHost in actions.mjs): { email, name }, from the list or typed
// in. Returns { host } or { error }.
export function cleanHost(b) {
  const email = normalizeEmail(b?.email), name = String(b?.name || "").trim().slice(0, 80);
  if (!email || !name) return { error: "Enter the new agent's name and email." };
  return { host: { email, name } };
}

// One agent's requests, every weekend and status, newest open house first: the ones they asked for (role "host") and
// the ones they're the secondary agent on (role "secondary"; only once approved or still waiting, never one that was
// declined or expired, which never involved them).
// Built field by field so nothing private (access details, other agents' contact details) can slip through.
export const historyFor = (all, email) => {
  const me = String(email || "").toLowerCase();
  const shown = (r) => isHost(r, me) || (isSecondary(r, me) && ["pending", "approved", "cancelled"].includes(r.status));
  return all.filter(shown)
    .sort((a, b) => b.iso.localeCompare(a.iso) || b.from - a.from)
    .map((r) => {
      const d = dayMeta(r.iso), l = r.listing || {}, host = isHost(r, me);
      return { id: r.id, status: r.status, mls: r.mls, iso: r.iso, from: r.from, to: r.to,
        addr: l.addr, city: l.city, zip: l.zip, img: l.img || null, day: d.label, date: d.date, time: fmtRange(r.from, r.to),
        role: host ? "host" : "secondary", hostName: host ? null : r.agent.name, secondaryName: r.secondary?.name || null,
        notes: host ? r.notes || "" : "", createdAt: r.createdAt, decidedAt: r.decidedAt || null, decidedBy: r.decidedByName || null,
        cancelRequested: !!r.cancelRequest && !r.cancelRequest.outcome, // same rule as openCancelRequest in changes.mjs
        // The secondary agent isn't asked for feedback; they only see that it was sent, not what it said (visitors too).
        feedback: r.feedback ? "sent" : host && feedbackOpen(r) ? "due" : null, visitors: host && r.feedback ? r.feedback.visitors : null };
    });
};

// Everyone the team can add a request for, by name: agents who have asked for or hosted an open house, and
// agents who signed the Support and Referral Agreement. The newest name and phone on their requests win.
export function knownAgents(all, agreements = []) {
  const by = new Map();
  for (const r of [...all].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    const email = String(r.agent?.email || "").toLowerCase();
    if (!email) continue;
    const p = by.get(email) || { email, name: "", phone: "" };
    if (r.agent.name) p.name = r.agent.name;
    if (r.phone) p.phone = r.phone;
    by.set(email, p);
  }
  for (const a of agreements) {
    const email = String(a.email || "").toLowerCase(), p = by.get(email);
    if (email && a.signedName && !p?.name) by.set(email, { phone: "", ...p, email, name: a.signedName });
  }
  return [...by.values()].filter((p) => p.name).sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
}

// The roster agents who can host an open house (texts.mjs; Active in Synergy OS): agents and brokers, not referral
// agents, who don't practice. Each with their emails, lowercase.
const hosts = (roster) => (roster?.agents || []).filter((a) => a.name && a.type !== "referral")
  .map((a) => ({ name: a.name, emails: (a.emails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean) }))
  .filter((a) => a.emails.length);
const byName = (a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email);

// Who the team can pick as host or secondary agent: everyone in knownAgents, every roster agent (signed in or not,
// by their first email), and anyone who's been a secondary agent (the team may have typed them in), by their latest
// name. [{ email, name }], by name.
export function agentDirectory(all, agreements = [], roster = { agents: [] }) {
  const list = knownAgents(all, agreements).map(({ email, name }) => ({ email, name }));
  const have = new Set(list.map((a) => a.email));
  for (const a of hosts(roster)) {
    if (!a.emails.some((e) => have.has(e))) { list.push({ email: a.emails[0], name: a.name }); have.add(a.emails[0]); }
  }
  for (const r of [...all].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))) {
    const s = r.secondary;
    if (s?.email && s.name && !have.has(s.email)) { list.push({ email: s.email, name: s.name }); have.add(s.email); }
  }
  return list.sort(byName);
}

// Who an agent can pick as their secondary agent: only the roster's current agents (hosts), never the agent asking
// (`me`, by any of their emails). Each is listed by the email they've used here, as host or secondary agent, so the
// confirmations reach the inbox they sign in with; else their first roster email. With no roster loaded, the team's
// list (agentDirectory) stands in, so agents can still add one. [{ email, name }], by name.
export function activeAgentDirectory(all, agreements = [], roster = { agents: [] }, me = "") {
  const current = hosts(roster);
  if (!current.length) return agentDirectory(all, agreements, roster).filter((a) => a.email !== String(me).toLowerCase());
  const used = new Set(all.flatMap((r) => [r.agent?.email, r.secondary?.email]).filter(Boolean).map((e) => String(e).toLowerCase()));
  const mine = String(me || "").toLowerCase();
  return current.filter((a) => !a.emails.includes(mine))
    .map((a) => ({ email: a.emails.find((e) => used.has(e)) || a.emails[0], name: a.name }))
    .sort(byName);
}

export const getRequest =(id) => (/^[a-f0-9]{32}$/.test(id) ? store().get(`req/${id}`, { type: "json" }) : null);
export const saveRequest = (r) => store().setJSON(`req/${r.id}`, r);

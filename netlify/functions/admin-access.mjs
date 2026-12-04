import {
  json, currentUser, getAccess, saveAccess, adminEmails, parseList, normalizeEmail, normalizeDomain, sameOrigin,
} from "../lib/shared.mjs";
import { getLimits } from "../lib/limits.mjs";
import { STATUSES, getStatuses, setStatus } from "../lib/agent-status.mjs";

// The Admin Console's Agents page (admins only).
// GET  -> who can sign in (emails and domains added here or set in Netlify), who's revoked, admins, team,
//         listing limits and agent statuses.
// PUT  { emails, domains } -> the lists added here. Adding an email that was revoked (and isn't on the list
//      already) gives it access back.
// POST { action: "revoke" | "restore", email } -> turns someone away (their history stays) or lets them back in.
//      Admins (set in Netlify) can't be revoked, and nobody can revoke themselves.
// POST { action: "status", email, status: "active" | "past" | "not_agent" } -> their agent status (agent-status.mjs).
export default async (req) => {
  const user = await currentUser(req);
  if (!user) return json(401, { error: "signed_out" });
  if (!user.admin) return json(403, { error: "admin_only" });

  if (req.method === "GET") {
    const [a, limits, statuses] = await Promise.all([getAccess(), getLimits(), getStatuses()]);
    return json(200, {
      emails: a.stored.emails, domains: a.stored.domains, revoked: a.stored.revoked, env: a.env,
      admins: adminEmails(), team: parseList(process.env.TEAM_EMAILS), limits, statuses,
    });
  }

  if (!sameOrigin(req)) return json(403, { error: "bad_origin" });
  const body = await req.json().catch(() => null);

  if (req.method === "PUT") {
    if (!body || !Array.isArray(body.emails) || !Array.isArray(body.domains)) return json(400, { error: "bad_request" });
    const emails = body.emails.map(normalizeEmail);
    const domains = body.domains.map(normalizeDomain);
    if (emails.includes(null) || domains.includes(null)) return json(400, { error: "invalid_entry" });
    // Only an email being added now gives back access that was revoked; saving the lists for any other change
    // (a domain added, someone else added) leaves everyone who's revoked as they are.
    const { revoked, stored } = await getAccess();
    const added = emails.filter((e) => !stored.emails.includes(e));
    const saved = await saveAccess({
      emails: [...new Set(emails)].sort(), domains: [...new Set(domains)].sort(),
      revoked: revoked.filter((e) => !added.includes(e)),
    });
    return json(200, { ok: true, revoked: saved.revoked });
  }

  if (req.method === "POST") {
    const email = normalizeEmail(body?.email);
    if (!email) return json(400, { error: "invalid_entry" });
    if (body.action === "revoke" || body.action === "restore") {
      if (body.action === "revoke" && adminEmails().includes(email)) return json(409, { error: "admin", message: "Admins are set in Netlify (ADMIN_EMAILS). Take them out there first." });
      if (body.action === "revoke" && email === user.email) return json(409, { error: "self", message: "You can't revoke your own access." });
      const { revoked } = await getAccess();
      const next = body.action === "revoke" ? [...new Set([...revoked, email])].sort() : revoked.filter((e) => e !== email);
      const saved = await saveAccess({ revoked: next });
      return json(200, { ok: true, revoked: saved.revoked });
    }
    if (body.action === "status") {
      if (!STATUSES[body.status]) return json(400, { error: "bad_status", statuses: Object.keys(STATUSES) });
      return json(200, { ok: true, statuses: await setStatus(email, body.status) });
    }
    return json(400, { error: "bad_request" });
  }

  return json(405, { error: "method_not_allowed" });
};
export const config = { path: "/api/admin/access" };

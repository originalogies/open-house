import crypto from "node:crypto";
import { agreementOn, getAgreement } from "./agreement.mjs";

const COOKIE = "oh_session";
// A sign-in lasts 90 days on that phone or computer, and starts over at 90 days whenever they come back
// (renewedSession), so someone who uses the site keeps their sign-in.
const SESSION_SECONDS = 90 * 24 * 60 * 60;
const RENEW_AFTER = 24 * 60 * 60; // renewed at most once a day, on the first visit after a day has passed

export const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

export const parseList = (v) =>
  [...new Set(String(v || "").split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];

export const adminEmails = () => parseList(process.env.ADMIN_EMAILS);

// ---- access rules -------------------------------------------------------
// Admins (ADMIN_EMAILS) can always sign in. Everyone else must match an
// allowed email address or an allowed email domain. Nothing configured = nobody.
// Someone whose access was revoked on the Agents page can't sign in, even at an allowed domain; their open
// houses, feedback and history stay. Restoring their access lets them back in.
export function isAllowed(email, access) {
  const e = String(email || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return false;
  if (adminEmails().includes(e)) return true;
  if ((access.revoked || []).includes(e)) return false;
  const domain = e.slice(at + 1);
  return access.emails.includes(e) || access.domains.includes(domain);
}

export const normalizeEmail = (s) => {
  const v = String(s || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
};
export const normalizeDomain = (s) => {
  const v = String(s || "").trim().toLowerCase().replace(/^@/, "");
  return /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(v) ? v : null;
};

async function store() {
  const { getStore } = await import("@netlify/blobs");
  return getStore({ name: "open-house", consistency: "strong" }); // removing someone takes effect on their next click
}

// Stored list (managed by admins in the portal) plus the optional env seed lists.
// The stored blob is { emails, domains, revoked }: revoked holds the people turned away on the Agents page.
export async function getAccess() {
  const stored = (await (await store()).get("access", { type: "json" }).catch(() => null)) || {};
  const envEmails = parseList(process.env.ALLOWED_EMAILS);
  const envDomains = parseList(process.env.ALLOWED_DOMAINS);
  return {
    emails: [...new Set([...(stored.emails || []), ...envEmails])],
    domains: [...new Set([...(stored.domains || []), ...envDomains])],
    revoked: stored.revoked || [],
    stored: { emails: stored.emails || [], domains: stored.domains || [], revoked: stored.revoked || [] },
    env: { emails: envEmails, domains: envDomains },
  };
}

// Changes only the lists given; the others stay as they are.
export async function saveAccess(next) {
  const s = await store();
  const cur = (await s.get("access", { type: "json" }).catch(() => null)) || {};
  const merged = { emails: cur.emails || [], domains: cur.domains || [], revoked: cur.revoked || [], ...next };
  await s.setJSON("access", merged);
  return merged;
}

// ---- signed session cookie ----------------------------------------------
function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to a random string of 32+ characters");
  return s;
}
const mac = (data) => crypto.createHmac("sha256", secret()).update(data).digest("base64url");

export function makeSession(user) {
  const body = Buffer.from(
    JSON.stringify({ email: user.email, name: user.name, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })
  ).toString("base64url");
  return `${body}.${mac(body)}`;
}

export function readSession(req) {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [body, sig] = m[1].split(".");
  if (!body || !sig) return null;
  const good = mac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString());
    return s.exp > Date.now() / 1000 ? s : null;
  } catch {
    return null;
  }
}

// "Secure" is dropped on plain http://localhost so Safari accepts the cookie during local development.
const secureFlag = (req) => (new URL(req.url).protocol === "https:" ? "; Secure" : "");
export const sessionCookie = (value, req) =>
  `${COOKIE}=${value}; Path=/; HttpOnly${secureFlag(req)}; SameSite=Lax; Max-Age=${SESSION_SECONDS}`;
export const clearCookie = (req) => `${COOKIE}=; Path=/; HttpOnly${secureFlag(req)}; SameSite=Lax; Max-Age=0`;

// A fresh 90-day cookie for a valid sign-in that's a day old or more (sign-ins from before Nov 19, 2026 lasted
// 7 days, so they're renewed on the next visit too). Null when there's no valid sign-in or it's newer than that.
export function renewedSession(req, now = Date.now()) {
  const s = readSession(req);
  if (!s || s.exp - now / 1000 > SESSION_SECONDS - RENEW_AFTER) return null;
  return sessionCookie(makeSession({ email: s.email, name: s.name }), req);
}

// Current signed-in user, re-checked against the live allowlist on every call so
// removing someone takes effect immediately.
// mustSign: an agent who hasn't signed the Support and Referral Agreement yet (agreement.mjs). Until they
// do, the agent pages show only the agreement and the agent API answers 403 agreement_required.
export async function currentUser(req) {
  const s = readSession(req);
  if (!s) return null;
  const on = agreementOn();
  const [access, agreement] = await Promise.all([getAccess(), on ? getAgreement(s.email) : null]); // read together
  if (!isAllowed(s.email, access)) return null;
  const admin = adminEmails().includes(s.email);
  const team = admin || parseList(process.env.TEAM_EMAILS).includes(s.email);
  return { email: s.email, name: s.name, admin, team, mustSign: on && !team && agreement?.status !== "signed", agreement: agreement?.status || null };
}

// Reject cross-site writes.
export function sameOrigin(req) {
  const o = req.headers.get("origin");
  return !o || o === new URL(req.url).origin;
}

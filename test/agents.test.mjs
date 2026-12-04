import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// The Agents page (admin/console.js, /api/admin/access): Revoke turns someone away but keeps them and their
// history, Restore access lets them back in, and each person's agent status (Active, Past, Not an agent) is set
// by hand. Also the Admin Console's table columns, saved on the account (/api/profile { table }).

process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "desk@synergyrealtors.com";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
delete process.env.ALLOWED_EMAILS;
delete process.env.DOCUSEAL_API_KEY;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-agents-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const { makeSession, isAllowed } = await import("../netlify/lib/shared.mjs");
const fn = async (name) => (await import(`../netlify/functions/${name}.mjs`)).default;
const [accessApi, meApi, profileApi] = await Promise.all(["admin-access", "me", "profile"].map(fn));
const SITE = "https://open-house.synergyrealtors.com";
const session = (email, name) => `oh_session=${makeSession({ email, name })}`;
const BOSS = session("boss@synergyrealtors.com", "Boss Person");
const DESK = session("desk@synergyrealtors.com", "Front Desk");
const PAT = session("pat@synergyrealtors.com", "Pat Agent");
const GUEST = session("guest@gmail.com", "Gail Guest");
const call = (handler, method, url, { cookie = "", body, origin = SITE } = {}) => handler(new Request(`${SITE}${url}`, {
  method, body: body && JSON.stringify(body),
  headers: { cookie, origin, ...(body && { "content-type": "application/json" }) } }));
const access = async () => (await call(accessApi, "GET", "/api/admin/access", { cookie: BOSS })).json();
const post = (body, cookie = BOSS, opts) => call(accessApi, "POST", "/api/admin/access", { cookie, body, ...opts });
const put = (body) => call(accessApi, "PUT", "/api/admin/access", { cookie: BOSS, body });
const signedIn = async (cookie) => (await call(meApi, "GET", "/api/me", { cookie })).status === 200;

test("a revoked address can't sign in, even at an allowed domain; admins always can", () => {
  const a = { emails: ["guest@gmail.com"], domains: ["synergyrealtors.com"], revoked: ["pat@synergyrealtors.com", "guest@gmail.com", "boss@synergyrealtors.com"] };
  assert.ok(!isAllowed("Pat@SynergyRealtors.com", a), "revoked, whatever the capitals");
  assert.ok(!isAllowed("guest@gmail.com", a), "revoked even though they were added by hand");
  assert.ok(isAllowed("kim@synergyrealtors.com", a), "others at the domain still can");
  assert.ok(isAllowed("boss@synergyrealtors.com", a), "admins can't be locked out from here");
  assert.ok(isAllowed("kim@synergyrealtors.com", { emails: [], domains: ["synergyrealtors.com"] }), "older access records have no revoked list");
});

test("revoking signs someone out right away and restoring lets them back in", async () => {
  assert.ok(await signedIn(PAT));
  let r = await post({ action: "revoke", email: "Pat@SynergyRealtors.com" });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).revoked, ["pat@synergyrealtors.com"]);
  assert.equal(await signedIn(PAT), false, "their existing sign-in stops working");
  assert.deepEqual((await access()).revoked, ["pat@synergyrealtors.com"]);

  r = await post({ action: "restore", email: "pat@synergyrealtors.com" });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).revoked, []);
  assert.ok(await signedIn(PAT));
});

test("admins can't be revoked, and only admins can revoke", async () => {
  let r = await post({ action: "revoke", email: "boss@synergyrealtors.com" });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "admin");

  r = await post({ action: "revoke", email: "kim@synergyrealtors.com" }, session("kim@synergyrealtors.com", "Kim"));
  assert.equal(r.status, 403, "an agent can't use the Agents page");
  r = await post({ action: "revoke", email: "pat@synergyrealtors.com" }, DESK);
  assert.equal(r.status, 403, "nor can the team");
  r = await post({ action: "revoke", email: "pat@synergyrealtors.com" }, BOSS, { origin: "https://elsewhere.example" });
  assert.equal(r.status, 403, "no changes from other sites");
  assert.equal((await post({ action: "revoke", email: "not an email" })).status, 400);
  assert.equal((await post({ action: "delete", email: "pat@synergyrealtors.com" })).status, 400);
  assert.deepEqual((await access()).revoked, [], "nothing above revoked anyone");
});

test("editing the email list keeps who's revoked, and adding a revoked email again gives it back", async () => {
  assert.equal((await put({ emails: ["guest@gmail.com"], domains: [] })).status, 200);
  assert.ok(await signedIn(GUEST));
  await post({ action: "revoke", email: "guest@gmail.com" });
  await post({ action: "revoke", email: "pat@synergyrealtors.com" });
  assert.equal(await signedIn(GUEST), false);

  // Adding a domain (the guest is still on the email list) leaves both revoked.
  let r = await put({ emails: ["guest@gmail.com"], domains: ["georgeandnoonan.com"] });
  assert.deepEqual((await r.json()).revoked, ["guest@gmail.com", "pat@synergyrealtors.com"]);
  assert.equal(await signedIn(GUEST), false);

  // "Add agent" with a revoked address restores them.
  r = await put({ emails: ["guest@gmail.com", "pat@synergyrealtors.com"], domains: ["georgeandnoonan.com"] });
  assert.deepEqual((await r.json()).revoked, ["guest@gmail.com"]);
  assert.ok(await signedIn(PAT));

  const a = await access();
  assert.deepEqual(a.emails, ["guest@gmail.com", "pat@synergyrealtors.com"]);
  assert.deepEqual(a.domains, ["georgeandnoonan.com"]);
  assert.deepEqual(a.env.domains, ["synergyrealtors.com"]);

  await post({ action: "restore", email: "guest@gmail.com" });
  assert.ok(await signedIn(GUEST), "restored, and still on the list");
});

test("agent status is set by hand: Active by default, Past or Not an agent", async () => {
  assert.deepEqual((await access()).statuses, {});
  let r = await post({ action: "status", email: "Teresa@SynergyRealtors.com", status: "past" });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).statuses, { "teresa@synergyrealtors.com": "past" });
  await post({ action: "status", email: "nick@example.com", status: "not_agent" });
  assert.deepEqual((await access()).statuses, { "teresa@synergyrealtors.com": "past", "nick@example.com": "not_agent" });

  r = await post({ action: "status", email: "teresa@synergyrealtors.com", status: "active" });
  assert.deepEqual((await r.json()).statuses, { "nick@example.com": "not_agent" }, "Active is the default, so it isn't stored");

  r = await post({ action: "status", email: "nick@example.com", status: "retired" });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, "bad_status");
  assert.equal((await post({ action: "status", email: "nick@example.com", status: "past" }, DESK)).status, 403);
  assert.deepEqual((await access()).statuses, { "nick@example.com": "not_agent" });

  // A status is only a label for the Agents page: it doesn't change who can sign in.
  await post({ action: "status", email: "pat@synergyrealtors.com", status: "past" });
  assert.ok(await signedIn(PAT));
});

test("the team's table columns are saved on their account and come back with /api/me", async () => {
  const tables = async (cookie) => (await (await call(meApi, "GET", "/api/me", { cookie })).json()).tables;
  const save = (cookie, body) => call(profileApi, "POST", "/api/profile", { cookie, body });
  assert.deepEqual(await tables(BOSS), {});

  let r = await save(BOSS, { table: "agents", hidden: ["Listing limit", "Approved", "Approved"] });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).tables, { agents: { hidden: ["Listing limit", "Approved"] } });
  r = await save(BOSS, { table: "agents", widths: { Person: 260.4, "Agent status": 150 } });
  assert.deepEqual((await r.json()).tables.agents, { hidden: ["Listing limit", "Approved"], widths: { Person: 260, "Agent status": 150 } }, "widths join the hidden columns");
  await save(BOSS, { table: "requests", hidden: ["Status"] });
  assert.deepEqual(Object.keys(await tables(BOSS)), ["agents", "requests"]);
  assert.deepEqual(await tables(DESK), {}, "each person has their own");

  assert.equal((await save(BOSS, { table: "agents", reset: true })).status, 200);
  assert.deepEqual(await tables(BOSS), { requests: { hidden: ["Status"] } });

  // Bad input changes nothing.
  for (const body of [
    { table: "Agents!", hidden: [] }, { table: "agents", hidden: "Person" }, { table: "agents", hidden: ["<script>"] },
    { table: "agents", widths: { Person: 5 } }, { table: "agents", widths: { Person: "wide" } }, { table: "agents", widths: [300] }, { table: "agents" },
  ]) assert.equal((await save(BOSS, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(await tables(BOSS), { requests: { hidden: ["Status"] } });

  // Agents don't have Admin Console tables.
  assert.equal((await save(PAT, { table: "requests", hidden: ["Status"] })).status, 403);
  assert.equal((await (await call(meApi, "GET", "/api/me", { cookie: PAT })).json()).tables, undefined);
  // The look picked from the avatar menu is kept alongside.
  assert.equal((await save(BOSS, { theme: "dark" })).status, 200);
  assert.deepEqual(await tables(BOSS), { requests: { hidden: ["Status"] } });
});

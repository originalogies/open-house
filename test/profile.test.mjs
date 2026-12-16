import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// The light or dark look picked from the avatar menu (nav.js) is saved on the person's account (profile.mjs,
// /api/profile) and handed back by /api/me, so it survives signing out and follows them to other devices.

process.env.SESSION_SECRET = "x".repeat(40);
process.env.ADMIN_EMAILS = "boss@synergyrealtors.com";
process.env.TEAM_EMAILS = "";
process.env.ALLOWED_DOMAINS = "synergyrealtors.com";
delete process.env.DOCUSEAL_API_KEY;

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oh-profile-"));
const blobs = new BlobsServer({ directory: dir, token: "t" });
const { port } = await blobs.start();
const edge = `http://localhost:${port}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "test", token: "t" })).toString("base64");
after(async () => { await blobs.stop(); await fs.rm(dir, { recursive: true, force: true }); });

const { makeSession } = await import("../netlify/lib/shared.mjs");
const fn = async (name) => (await import(`../netlify/functions/${name}.mjs`)).default;
const [meApi, profileApi] = await Promise.all(["me", "profile"].map(fn));
const SITE = "https://open-house.synergyrealtors.com";
const session = (email, name) => `oh_session=${makeSession({ email, name })}`;
const PAT = session("pat@synergyrealtors.com", "Pat Agent");
const call = (handler, method, url, { cookie = "", body, origin = SITE } = {}) => handler(new Request(`${SITE}${url}`, {
  method, body: body && JSON.stringify(body),
  headers: { cookie, origin, ...(body && { "content-type": "application/json" }) } }));
const themeOf = async (cookie) => (await (await call(meApi, "GET", "/api/me", { cookie })).json()).theme;
const pick = (cookie, theme, opts) => call(profileApi, "POST", "/api/profile", { cookie, body: { theme }, ...opts });

test("an account follows the device until a look is picked", async () => {
  assert.equal(await themeOf(PAT), "auto");
});

test("the picked look is kept on the account, through signing out and on another device", async () => {
  const r = await pick(PAT, "dark");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { theme: "dark" });
  assert.equal(await themeOf(PAT), "dark");

  // A new sign-in (after signing out, or on another phone) is a new session for the same account.
  const later = session("Pat@SynergyRealtors.com", "Pat Agent");
  assert.equal(await themeOf(later), "dark", "the email's capitals don't matter");

  assert.equal((await pick(later, "light")).status, 200);
  assert.equal(await themeOf(PAT), "light", "the last pick is the one kept");
  assert.equal((await pick(PAT, "auto")).status, 200);
  assert.equal(await themeOf(PAT), "auto");
});

test("the Open House Finder is announced once: new, then seen, then opened, and never back", async () => {
  const cookie = session("newsy@synergyrealtors.com", "Newsy Agent");
  const stage = async () => (await (await call(meApi, "GET", "/api/me", { cookie })).json()).finderNews;
  const tell = (body, opts) => call(profileApi, "POST", "/api/profile", { cookie, body, ...opts });
  assert.equal(await stage(), "new");
  assert.equal((await tell({ news: "finder", stage: "seen" })).status, 200);
  assert.equal(await stage(), "seen", "the popup won't open again, on any device");
  assert.equal((await tell({ news: "finder", stage: "opened" })).status, 200);
  assert.equal(await stage(), "opened");
  assert.deepEqual(await (await tell({ news: "finder", stage: "seen" })).json(), { news: "finder", stage: "opened" }, "it doesn't go back");
  assert.equal(await stage(), "opened");
  assert.equal((await tell({ news: "finder", stage: "forgotten" })).status, 400);
  assert.equal((await tell({ news: "constructor", stage: "seen" })).status, 400);
  assert.equal((await call(profileApi, "POST", "/api/profile", { cookie: "", body: { news: "finder", stage: "seen" } })).status, 401);
  assert.equal(await themeOf(cookie), "auto", "their look is untouched");
});

test("each account has its own look", async () => {
  const boss = session("boss@synergyrealtors.com", "Boss Person");
  await pick(boss, "dark");
  await pick(PAT, "light");
  assert.equal(await themeOf(boss), "dark");
  assert.equal(await themeOf(PAT), "light");
});

test("only the signed-in person can change their own look, and only to light, dark or auto", async () => {
  assert.equal((await pick("", "dark")).status, 401);
  assert.equal((await pick(PAT, "purple")).status, 400);
  assert.equal((await pick(PAT, undefined)).status, 400);
  assert.equal((await pick(PAT, "dark", { origin: "https://elsewhere.example" })).status, 405, "no changes from other sites");
  assert.equal((await call(profileApi, "GET", "/api/profile", { cookie: PAT })).status, 405);
  assert.equal(await themeOf(PAT), "light", "nothing above changed it");
});

// Their Google profile photo is saved on their account at each sign-in (auth-google.mjs, profile.mjs setPicture)
// and handed back by /api/me for the avatar (nav.js).
test("the Google photo from a sign-in becomes their avatar, on every device, and follows changes", async () => {
  process.env.GOOGLE_CLIENT_ID = "client-1";
  const signIn = fn("auth-google");
  const realFetch = globalThis.fetch;
  let claims = {};
  globalThis.fetch = async (url, init) => String(url).startsWith("https://oauth2.googleapis.com/tokeninfo")
    ? new Response(JSON.stringify({ aud: "client-1", iss: "https://accounts.google.com", exp: String(Math.floor(Date.now() / 1000) + 600),
      email_verified: "true", email: "Photo@SynergyRealtors.com", name: "Photo Agent", ...claims }))
    : realFetch(url, init);
  try {
    const handler = await signIn;
    const login = async (picture) => {
      claims = picture === undefined ? {} : { picture };
      const r = await call(handler, "POST", "/api/auth/google", { body: { credential: "token" } });
      assert.equal(r.status, 200, "the photo never gets in the way of signing in");
    };
    const cookie = session("photo@synergyrealtors.com", "Photo Agent");
    const pictureOf = async () => (await (await call(meApi, "GET", "/api/me", { cookie })).json()).picture;

    assert.equal(await pictureOf(), null, "no photo before they've signed in with one");
    await pick(cookie, "dark");
    await login("https://lh3.googleusercontent.com/a/ACg8ocK-abc=s96-c");
    assert.equal(await pictureOf(), "https://lh3.googleusercontent.com/a/ACg8ocK-abc=s160-c", "asked for big enough to stay sharp on a phone");
    assert.equal(await themeOf(cookie), "dark", "their look is kept");

    await login("https://lh3.googleusercontent.com/a/ACg8ocK-new=s96-c");
    assert.equal(await pictureOf(), "https://lh3.googleusercontent.com/a/ACg8ocK-new=s160-c", "a new photo replaces the old one");

    await login("https://evil.example/me.png");
    assert.equal(await pictureOf(), null, "only Google's own photo addresses are kept");
    await login("http://lh3.googleusercontent.com/a/x=s96-c");
    assert.equal(await pictureOf(), null);
    await login("https://lh3.googleusercontent.com/a/back=s96-c");
    await login(undefined);
    assert.equal(await pictureOf(), null, "none sent, none kept: the avatar goes back to initials");
    assert.equal(await themeOf(cookie), "dark");
  } finally {
    globalThis.fetch = realFetch;
  }
});

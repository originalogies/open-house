import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

// Repliers calls name the visitor they're made for (X-Repliers-Forwarded-For, netlify/lib/listings.mjs), so Repliers'
// firewall and rate limits treat each visitor on their own. Calls made for no visitor send no IP and use the background key.
process.env.REPLIERS_API_KEY = "visitor-key";
process.env.REPLIERS_BACKGROUND_API_KEY = "background-key";

const sent = [];
globalThis.fetch = async (url, init) => {
  if (new URL(String(url)).hostname !== "api.repliers.io") throw new Error(`no network in tests: ${url}`);
  sent.push(init.headers);
  return Response.json({ numPages: 1, listings: [] });
};
const { repliers, listingDetail, forVisitor, visitorIp } = await import("../netlify/lib/listings.mjs");
const page = (headers = {}) => new Request("https://open-house.synergyrealtors.com/api/listings", { headers });
const last = () => sent[sent.length - 1];

test("the visitor's IP is Netlify's, and a local or made-up one is none", () => {
  assert.equal(visitorIp(page(), { ip: "203.0.113.7" }), "203.0.113.7");
  assert.equal(visitorIp(page(), { ip: "2001:db8::42" }), "2001:db8::42");
  assert.equal(visitorIp(page({ "x-nf-client-connection-ip": "198.51.100.4" })), "198.51.100.4", "the header when there's no context");
  assert.equal(visitorIp(page(), { ip: "::ffff:203.0.113.7" }), "203.0.113.7");
  for (const ip of ["127.0.0.1", "::1", "10.0.0.5", "172.20.1.1", "192.168.1.9", "fd00::1", "fe80::1", "not-an-ip", ""])
    assert.equal(visitorIp(page(), { ip }), null, ip || "(blank)");
  // Not behind Cloudflare's proxy, so CF-Connecting-IP is whatever the browser sent: never trusted.
  assert.equal(visitorIp(page({ "cf-connecting-ip": "198.51.100.99" })), null);
});

test("a visitor's request names them, with the site's key", async () => {
  const handler = forVisitor(async (req, context) => {
    await repliers(new URLSearchParams({ status: "A" }));
    await listingDetail("21413668");
    return context.marker;
  });
  assert.equal(await handler(page(), { ip: "203.0.113.7", marker: "passed through" }), "passed through");
  for (const h of sent.slice(-2)) {
    assert.equal(h["X-Repliers-Forwarded-For"], "203.0.113.7");
    assert.equal(h["REPLIERS-API-KEY"], "visitor-key");
  }
  // Two visitors at once each keep their own IP.
  await Promise.all([handler(page(), { ip: "203.0.113.1" }), handler(page(), { ip: "203.0.113.2" })]);
  assert.deepEqual(sent.slice(-4).map((h) => h["X-Repliers-Forwarded-For"]).sort(), ["203.0.113.1", "203.0.113.1", "203.0.113.2", "203.0.113.2"]);
});

test("without a usable IP, a visitor's request sends none rather than a wrong one", async () => {
  await forVisitor(() => repliers(new URLSearchParams()))(page(), { ip: "127.0.0.1" });
  assert.equal(last()["X-Repliers-Forwarded-For"], undefined);
  assert.equal(last()["REPLIERS-API-KEY"], "visitor-key");
});

test("a call made for no visitor uses the background key and sends no IP", async () => {
  await repliers(new URLSearchParams());
  assert.equal(last()["X-Repliers-Forwarded-For"], undefined);
  assert.equal(last()["REPLIERS-API-KEY"], "background-key");
  delete process.env.REPLIERS_BACKGROUND_API_KEY;
  await repliers(new URLSearchParams());
  assert.equal(last()["REPLIERS-API-KEY"], "visitor-key", "the site's key until a background key is set");
});

test("every function that can reach Repliers names the visitor", async () => {
  const dir = new URL("../netlify/functions/", import.meta.url);
  for (const name of await fs.readdir(dir)) {
    const src = await fs.readFile(new URL(name, dir), "utf8");
    if (!/from "\.\.\/lib\/(listings|finder|actions)\.mjs"/.test(src)) continue;
    assert.match(src, /^export default forVisitor\(/m, `${name} calls Repliers without the visitor's IP`);
  }
});

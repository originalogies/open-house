// Before and after screenshots of the portal pages a change touches, side by side, at desktop (1280px) and
// phone (390px) widths.
//
//   npm run shots                       pages changed since main
//   npm run shots -- /my-open-houses/   just these pages
//   npm run shots -- --base HEAD~1      compare against another commit or branch
//
// "Before" is open-house/portal as it is in the base (main by default); "after" is this working copy, saved
// or not. Both are served as plain files and every /api/* call is answered with the sample data in
// scripts/shots-data.mjs, so the pages show signed in and nothing reaches production (no Netlify, no
// Google sign-in, no emails). Listing photos and map tiles are left out. Animations are off, so the
// pictures are steady. Uses the Google Chrome installed on this computer.
//
// Results go to .shots/ (not committed): .shots/<page>-desktop.png and -phone.png are the side-by-side
// images; .shots/before/ and .shots/after/ have the single screenshots.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { api } from "./shots-data.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTAL = "open-house/portal";
const OUT = path.join(ROOT, ".shots");
const AGENT_PAGES = ["/", "/my-open-houses/", "/open-house-finder/", "/how-it-works/", "/how-compensation-works/"];
// Pages that need an id in the address to show anything.
const QUERY = { "/feedback/": "?id=sample", "/respond/": "?id=sample" };
const WIDTHS = [["desktop", 1280, 900], ["phone", 390, 844]];

const args = process.argv.slice(2);
let base = "main";
const asked = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--base") base = args[++i];
  else asked.push(args[i].endsWith("/") ? args[i] : args[i] + "/");
}
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" });

// The pages to shoot: the ones asked for, or each page whose file changed since the base. A shared file
// (nav, brand, sign-in, dialogs) changes every agent page; the Admin Console's scripts change /admin/.
function changedPages() {
  const files = [...git("diff", "--name-only", base, "--", PORTAL).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard", "--", PORTAL).split("\n")].filter(Boolean);
  const pages = new Set();
  for (const f of files) {
    const rel = f.slice(PORTAL.length + 1);
    if (rel === "index.html") pages.add("/");
    else if (/^[^/]+\/index\.html$/.test(rel)) pages.add("/" + rel.split("/")[0] + "/");
    else if (rel.startsWith("admin/")) pages.add("/admin/");
    else if (/\.(css|js)$/.test(rel)) AGENT_PAGES.forEach((p) => pages.add(p));
  }
  return [...pages];
}
const pages = asked.length ? asked : changedPages();
if (!pages.length) { console.log(`No page under ${PORTAL} differs from ${base}. Name pages to shoot them anyway: npm run shots -- /`); process.exit(0); }

// The base's copy of the portal, unpacked to a temporary folder.
const beforeDir = fs.mkdtempSync(path.join(os.tmpdir(), "oh-shots-"));
const tarFile = path.join(beforeDir, "portal.tar");
git("archive", "-o", tarFile, base, PORTAL);
execFileSync("tar", ["-xf", tarFile, "-C", beforeDir]);

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".mp4": "video/mp4", ".svg": "image/svg+xml" };
function serve(dir) {
  const server = http.createServer((q, res) => {
    let p = decodeURIComponent(new URL(q.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.join(dir, p);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}
const servers = { before: await serve(path.join(beforeDir, PORTAL)), after: await serve(path.join(ROOT, PORTAL)) };
const url = (side) => `http://127.0.0.1:${servers[side].address().port}`;

const name = (page) => (page === "/" ? "home" : page.replace(/^\/|\/$/g, "").replace(/\//g, "-"));
fs.rmSync(OUT, { recursive: true, force: true });
for (const d of ["before", "after"]) fs.mkdirSync(path.join(OUT, d), { recursive: true });

const browser = await chromium.launch({ channel: "chrome" }).catch((e) => {
  console.error("Couldn't start Google Chrome. Is it installed?\n" + e.message);
  process.exit(1);
});
for (const [tag, width, height] of WIDTHS) {
  const phone = width < 768;
  for (const side of ["before", "after"]) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: "light", reducedMotion: "reduce" });
    await ctx.route(/cdn\.repliers\.io|openstreetmap|accounts\.google|googleusercontent/, (r) => r.abort());
    for (const page of pages) {
      const team = page.startsWith("/admin/") || page.startsWith("/respond/") || page.startsWith("/listings/");
      await ctx.unroute("**/api/**");
      await ctx.route("**/api/**", (r) => {
        const u = new URL(r.request().url());
        const [status, body] = api(u.pathname + u.search, { team });
        r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      });
      const tab = await ctx.newPage();
      await tab.goto(url(side) + page + (QUERY[page] || ""), { waitUntil: "networkidle" }).catch(() => {});
      await tab.waitForTimeout(800);
      await tab.screenshot({ path: path.join(OUT, side, `${name(page)}-${tag}.png`), fullPage: true });
      await tab.close();
    }
    await ctx.close();
  }
}

// Side by side: before on the left, after on the right.
const tab = await browser.newPage({ viewport: { width: 1400, height: 800 } });
const img = (side, file) => fs.existsSync(path.join(OUT, side, file)) ? `data:image/png;base64,${fs.readFileSync(path.join(OUT, side, file)).toString("base64")}` : "";
for (const page of pages) for (const [tag, width] of WIDTHS) {
  const file = `${name(page)}-${tag}.png`;
  const col = (side) => `<figure><figcaption>${side === "before" ? `Before (${base})` : "After (this copy)"}</figcaption><img src="${img(side, file)}"></figure>`;
  await tab.setContent(`<style>body{margin:0;padding:20px;font:16px system-ui;background:#fff}h1{font-size:20px;margin:0 0 12px}.r{display:flex;gap:24px;align-items:flex-start}figure{margin:0;flex:1}figcaption{font-weight:700;margin:0 0 6px}img{width:100%;border:1px solid #ccc}</style><h1>${page} · ${width}px</h1><div class="r">${col("before")}${col("after")}</div>`);
  await tab.waitForLoadState("load");
  await tab.screenshot({ path: path.join(OUT, file), fullPage: true });
}
await browser.close();
for (const s of Object.values(servers)) s.close();
fs.rmSync(beforeDir, { recursive: true, force: true });

console.log(`Compared ${pages.join(", ")} against ${base}:`);
for (const page of pages) for (const [tag] of WIDTHS) console.log("  " + path.join(".shots", `${name(page)}-${tag}.png`));

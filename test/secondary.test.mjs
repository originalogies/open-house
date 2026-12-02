import test from "node:test";
import assert from "node:assert/strict";
import { cleanSecondary, agentDirectory, activeAgentDirectory, historyFor, isSecondary } from "../netlify/lib/requests.mjs";
import { capture, ics, sendConfirmed, sendReminder, sendUpdated, sendCancelled, sendFeedbackAsk, sendDeclined, sendRequestSent } from "../netlify/lib/email.mjs";

// The secondary agent on an open house (r.secondary in requests.mjs).
const listing = { mls: "21000001", addr: "1 Elm St", city: "Southlake", zip: "76092", price: 500000, img: "x.jpg" };
const req = (over = {}) => ({
  id: "a".repeat(32), mls: listing.mls, day: "sat", iso: "2026-12-12", from: 13.5, to: 15.5, listing,
  agent: { email: "pat@synergyrealtors.com", name: "Pat Lee" }, secondary: { email: "sam@synergyrealtors.com", name: "Sam Cruz" },
  status: "approved", createdAt: 1, decidedAt: 2, decidedByName: "Kelly", site: "https://open-house.synergyrealtors.com", ...over,
});
const info = { access: "Lockbox 1234", instr: [] };

test("checking the secondary agent", () => {
  const dir = [{ email: "sam@synergyrealtors.com", name: "Sam Cruz" }, { email: "pat@synergyrealtors.com", name: "Pat Lee" }];
  assert.deepEqual(cleanSecondary(null, "pat@synergyrealtors.com"), { secondary: null });
  assert.deepEqual(cleanSecondary({ email: "" }, "pat@synergyrealtors.com"), { secondary: null });
  // Agents pick from the list; the list's name is used, whatever the page sent.
  assert.deepEqual(cleanSecondary({ email: " SAM@synergyrealtors.com ", name: "Someone" }, "pat@synergyrealtors.com", dir),
    { secondary: { email: "sam@synergyrealtors.com", name: "Sam Cruz" } });
  assert.match(cleanSecondary({ email: "stranger@example.com" }, "pat@synergyrealtors.com", dir).error, /from the list/);
  assert.match(cleanSecondary({ email: "pat@synergyrealtors.com" }, "Pat@synergyrealtors.com", dir).error, /can't be the agent hosting/);
  // The team may type anyone, with a name.
  assert.deepEqual(cleanSecondary({ email: "new@example.com", name: " New Agent " }, "pat@synergyrealtors.com"),
    { secondary: { email: "new@example.com", name: "New Agent" } });
  assert.match(cleanSecondary({ email: "new@example.com" }, "pat@synergyrealtors.com").error, /name and email/);
  assert.match(cleanSecondary({ email: "not an email", name: "X" }, "pat@synergyrealtors.com").error, /name and email/);
});

test("the agent directory joins past requesters, signed agreements and the roster", () => {
  const all = [req({ secondary: undefined })];
  const agreements = [{ email: "lee@synergyrealtors.com", signedName: "Lee Park" }];
  const roster = { agents: [{ name: "Robin Fox", phone: "+18175550100", emails: ["robin@synergyrealtors.com", "robin@gmail.com"] },
    { name: "Pat Lee", phone: "+18175550101", emails: ["pat.personal@gmail.com", "pat@synergyrealtors.com"] }]};
  assert.deepEqual(agentDirectory(all, agreements, roster), [
    { email: "lee@synergyrealtors.com", name: "Lee Park" },
    { email: "pat@synergyrealtors.com", name: "Pat Lee" }, // already known by one of the roster's emails: listed once
    { email: "robin@synergyrealtors.com", name: "Robin Fox" },
  ]);
  // Someone who's only been a secondary agent (the team may have typed them in) is listed too, unless already there.
  const typed = [...all, req({ id: "d".repeat(32), createdAt: 5, secondary: { email: "new@example.com", name: "New Agent" } }),
    req({ id: "e".repeat(32), createdAt: 6, secondary: { email: "robin@synergyrealtors.com", name: "Robin Typed" } })];
  assert.deepEqual(agentDirectory(typed, agreements, roster).map((a) => a.name), ["Lee Park", "New Agent", "Pat Lee", "Robin Fox"]);
});

// The roster: the Active agents in Synergy OS, signed in here or not.
const roster = { agents: [
  { name: "Kaylee Rodriguez", phone: "+14695550100", emails: ["kaylee@synergyrealtors.com", "kaylee.tx@gmail.com"], type: "agent" },
  { name: "Pat Lee", phone: "+18175550101", emails: ["pat.work@synergyrealtors.com", "pat@synergyrealtors.com"], type: "agent" },
  { name: "Robin Fox", phone: "+18175550102", emails: ["robin@synergyrealtors.com", "robin.fox@gmail.com"], type: "broker" },
  { name: "Rusty Refer", phone: "+18175550103", emails: ["rusty@example.com"], type: "referral" },
] };
// Past open houses: Sam left the company; Robin signed in with a personal email.
const past = [req({ secondary: { email: "sam@synergyrealtors.com", name: "Sam Cruz" } }),
  req({ id: "f".repeat(32), createdAt: 9, agent: { email: "robin.fox@gmail.com", name: "Robin Fox" }, secondary: undefined })];

test("the team picks from everyone: past agents and every current roster agent, signed in or not", () => {
  const names = agentDirectory(past, [], roster).map((a) => `${a.name} ${a.email}`);
  assert.deepEqual(names, ["Kaylee Rodriguez kaylee@synergyrealtors.com", "Pat Lee pat@synergyrealtors.com",
    "Robin Fox robin.fox@gmail.com", "Sam Cruz sam@synergyrealtors.com"]); // no referral agent
});

test("agents pick only from the current agents on the roster, never themselves", () => {
  const list = activeAgentDirectory(past, [], roster, "Pat@synergyrealtors.com");
  assert.deepEqual(list, [
    { email: "kaylee@synergyrealtors.com", name: "Kaylee Rodriguez" }, // never signed in: their work email
    { email: "robin.fox@gmail.com", name: "Robin Fox" },               // the email they use here
  ]); // not Sam (gone), not Pat (asking, under either email), not the referral agent
  assert.ok(cleanSecondary({ email: "sam@synergyrealtors.com" }, "pat@synergyrealtors.com", list).error);
  assert.deepEqual(cleanSecondary({ email: "kaylee@synergyrealtors.com" }, "pat@synergyrealtors.com", list).secondary,
    { email: "kaylee@synergyrealtors.com", name: "Kaylee Rodriguez" });
  // No roster loaded: the team's list stands in, without the agent.
  assert.deepEqual(activeAgentDirectory(past, [], { agents: [] }, "pat@synergyrealtors.com").map((a) => a.name), ["Robin Fox", "Sam Cruz"]);
});

test("My Requests shows the secondary agent's open houses too, without the feedback or the notes", () => {
  const all = [
    req({ notes: "Bringing signs", feedback: { visitors: 3 } }),
    req({ id: "b".repeat(32), status: "declined" }), // declined: never involved the secondary agent
    req({ id: "c".repeat(32), agent: { email: "sam@synergyrealtors.com", name: "Sam Cruz" }, secondary: null }),
  ];
  const sam = historyFor(all, "Sam@synergyrealtors.com");
  assert.deepEqual(sam.map((r) => [r.id[0], r.role]), [["a", "secondary"], ["c", "host"]]);
  const a = sam[0];
  assert.equal(a.hostName, "Pat Lee");
  assert.equal(a.notes, "");
  assert.equal(a.feedback, "sent"); // they see it went in, not what it said
  assert.equal(a.visitors, null);
  assert.equal(a.time, "1:30 PM to 3:30 PM");
  const pat = historyFor(all, "pat@synergyrealtors.com");
  assert.equal(pat.length, 2);
  assert.equal(pat[0].role, "host");
  assert.equal(pat[0].secondaryName, "Sam Cruz");
  assert.equal(pat[0].notes, "Bringing signs");
  assert.equal(pat[0].visitors, 3);
  assert.ok(isSecondary(all[0], "SAM@synergyrealtors.com"));
  assert.ok(!isSecondary(all[2], "sam@synergyrealtors.com"));
});

test("the secondary agent gets the confirmation emails and calendar invite, not the rest", async () => {
  const r = req();
  const sent = await capture(async () => {
    await sendConfirmed(r); await sendReminder(r); await sendUpdated(r, { iso: r.iso, from: 13, to: 15 }, "Kelly"); await sendCancelled({ ...r, status: "cancelled" }, "Kelly");
    await sendFeedbackAsk(r, false); await sendDeclined(r); await sendRequestSent(r);
  }, info);
  const to = sent.map((m) => [].concat(m.to));
  for (const i of [0, 1, 2, 3]) assert.ok(to[i].includes("sam@synergyrealtors.com") && to[i].includes("pat@synergyrealtors.com"), sent[i].subject);
  for (const i of [4, 5, 6]) assert.deepEqual(to[i], ["pat@synergyrealtors.com"], sent[i].subject);
  assert.match(sent[0].html, /Secondary agent<\/td>[\s\S]*?Sam Cruz<br>sam@synergyrealtors\.com/);
  assert.match(sent[0].html, /approved Pat Lee&#x27;s open house, with Sam Cruz as secondary agent\.|approved Pat Lee's open house, with Sam Cruz as secondary agent\./);
  assert.match(sent[0].subject, /1:30 PM to 3:30 PM$/);
  assert.match(sent[1].html, /Pat Lee, with Sam Cruz, is hosting/);
  assert.match(sent[2].html, /Hi Pat and Sam,/);
  assert.match(sent[3].html, /hosted by Pat Lee with Sam Cruz has been cancelled/);
  assert.match(sent[6].html, /Secondary agent/); // the agent's own Request sent email lists who they added
  // Without a secondary agent, nothing about one shows.
  const [plain] = await capture(() => sendConfirmed(req({ secondary: undefined })), info);
  assert.doesNotMatch(plain.html, /Secondary agent|as secondary agent/);
  assert.equal(new Set([].concat(plain.to)).size, [].concat(plain.to).length);
});

test("the calendar invite lists the secondary agent as a guest", () => {
  const cal = ics(req()).replace(/\r\n /g, "");
  assert.match(cal, /ATTENDEE;[^\r\n]*CN="Sam Cruz":mailto:sam@synergyrealtors\.com/);
  assert.match(cal, /DTSTART:20261212T193000Z/); // 1:30 PM CST
  assert.doesNotMatch(ics(req({ secondary: undefined })), /Sam Cruz/);
});

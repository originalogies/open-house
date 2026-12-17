// Made-up answers for /api/* while scripts/shots.mjs takes screenshots, so pages render signed in with
// sample homes and requests and nothing reaches production. Dates are relative to today, so "this weekend"
// is always this weekend. Add a case to api() when a page needs data it doesn't get yet: any other
// request gets {} (most pages then show their empty or error state).

const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const now = Date.now();
// Monday to Sunday of this week (Central time is close enough for screenshots).
const monday = now - ((new Date(now).getUTCDay() + 6) % 7) * DAY;
const KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const week = Object.fromEntries(KEYS.map((k, i) => [k, { iso: iso(monday + i * DAY) }]));
const sat = week.sat.iso, sun = week.sun.iso;

export function user(team) {
  return {
    email: "sample.agent@example.com", name: "Sample Agent", team, admin: team,
    welcomeSeen: true, finderNews: "seen", theme: "light", agreement: "signed",
  };
}

const home = (mls, addr, price, more = {}) => ({
  mls, addr, city: "Southlake", zip: "76092", price, bd: 4, ba: 3, sf: 3400, dom: 20, lat: 32.94, lng: -97.14,
  days: ["sat", "sun"], mine: [], taken: [], instructions: ["Park on the street, not in the driveway.", "Turn off all lights when you leave."],
  ...more,
});
const listings = {
  week, open: ["sat", "sun"], firstHour: 9, lastHour: 19, cutoffEnabled: true, closesLabel: "Friday at 5:00 PM",
  listings: [
    home("20000001", "100 Sample Oak Ct", 1250000, { priority: true, dom: 3 }),
    home("20000002", "200 Example Lane", 980000, { vacant: true }),
    home("20000003", "300 Placeholder Dr", 1640000, { bd: 5, ba: 5, sf: 4800 }),
    home("20000004", "400 Demo Way", 875000, { locked: true }),
  ],
};

const req = (id, addr, when, status, more = {}) => {
  const t = now + when * DAY;
  return {
    id, addr, city: "Southlake", zip: "76092", iso: iso(t), from: 13, to: 15, endsAt: t + 2 * 3600000,
    day: new Date(t).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }),
    date: new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
    time: "1:00 PM to 3:00 PM", status, role: "host", visitors: status === "approved" && when < 0 ? 6 : 0, ...more,
  };
};
const requests = {
  requests: [
    req("r1", "100 Sample Oak Ct", 2, "approved"),
    req("r2", "200 Example Lane", 3, "pending"),
    req("r3", "300 Placeholder Dr", -12, "approved"),
    req("r4", "400 Demo Way", -26, "declined"),
  ],
};

const finder = {
  days: [{ iso: sat }, { iso: sun }],
  listings: [
    { mls: "20000001", addr: "100 Sample Oak Ct", city: "Southlake", price: 1250000, bd: 4, ba: 3, sf: 3600, lat: 32.94, lng: -97.14, gn: true, agent: "Sample Listing Agent", office: "Synergy Realty, LLC", sessions: [{ iso: sat, from: 12, to: 14, kind: "public" }] },
    { mls: "20000002", addr: "200 Example Lane", city: "Southlake", price: 980000, bd: 4, ba: 3, sf: 3100, lat: 32.95, lng: -97.16, agent: "Another Agent", office: "Example Realty", sessions: [{ iso: sun, from: 13, to: 15, kind: "public" }] },
  ],
};

// [status, body] for a request to path (with its query string) on a page signed in as team or not.
export function api(path, { team }) {
  const p = path.split("?")[0];
  if (p === "/api/me") return [200, user(team)];
  if (p === "/api/listings") return [200, listings];
  if (p === "/api/requests") return [200, requests];
  if (p === "/api/agents") return [200, { agents: [] }];
  if (p === "/api/finder/options") return [200, { cities: [{ name: "Southlake", n: 2, priority: true }, { name: "Colleyville", n: 0, priority: true }], hoods: [], weekend: { from: sat, to: sun } }];
  if (p === "/api/finder") return [200, finder];
  if (p === "/api/feedback" || p === "/api/respond") return [404, { error: "not found" }];
  return [200, {}];
}

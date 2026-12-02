const TZ = "America/Chicago";

// Open house times are hours of the day in Central time, in half-hour steps: 13 is 1:00 PM and 13.5 is 1:30 PM.
// Requests made before Dec 2026 are all on the hour.
export const STEP = 0.5;
export const onStep = (h) => Number.isFinite(h) && Number.isInteger(h / STEP);
const hm = (h) => { const whole = Math.floor(h); return [whole, Math.round((h - whole) * 60)]; };
// "1:00 PM", "1:30 PM".
export const fmtHour = (h) => { const [w, m] = hm(h); return `${w % 12 || 12}:${String(m).padStart(2, "0")} ${w >= 12 ? "PM" : "AM"}`; };
// "13:00", "13:30": the 24-hour form the MLS bot gets.
export const fmt24 = (h) => { const [w, m] = hm(h); return `${String(w).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };
export const fmtRange = (from, to) => `${fmtHour(from)} to ${fmtHour(to)}`;
export const fmtArrival = (from) => fmtHour(from - 0.5); // 30 minutes before the start

const parts = (date) =>
  Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(date).map((p) => [p.type, p.value])
  );

// The date, hour and minute in Central time. `at` is the time of day as an hour with its fraction (13.25 is 1:15 PM).
export const chicagoNow = (now = new Date()) => {
  const p = parts(now), hour = Number(p.hour), minute = Number(p.minute);
  return { date: `${p.year}-${p.month}-${p.day}`, hour, minute, at: hour + minute / 60 };
};

export const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const fmtReceived = (ms) =>
  new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(ms)).replace(" at ", ", ").replace(/, (\d{1,2}:\d{2})/, " at $1") + " CT";

// Chicago wall-clock time -> UTC Date (handles CDT/CST). `hour` may carry minutes as a fraction (13.5 is 1:30 PM).
export const chicagoToUtc = (iso, hour) => {
  const [y, m, d] = iso.split("-").map(Number), [whole, min] = hm(hour);
  for (const off of [5, 6]) {
    const c = new Date(Date.UTC(y, m - 1, d, whole + off, min));
    if (Number(parts(c).hour) === whole) return c;
  }
  return new Date(Date.UTC(y, m - 1, d, whole + 6, min));
};

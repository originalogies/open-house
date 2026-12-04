# Open House Portal: project summary

Last updated: 2026-12-02

This document records what has been built, how it fits together, how it is configured, and what is still open. For day-to-day usage see `open-house/README.md`; for email template fields see `open-house/emails/README.md`.

## What it is

A weekly open house request system for George & Noonan Real Estate Group listings at Synergy Realty, LLC.

1. The George & Noonan team chooses which listings are published for the week (Monday to Sunday) and which days of the week each home allows open houses (Saturday and Sunday unless they change it), and adds instructions and access details. Admins can also add homes that aren't on the MLS yet.
2. Synergy agents sign in with Google, pick a listing, a day the seller allows that's still ahead this week, and a time range between 9:00 AM and 7:00 PM in half-hour steps, optionally add a secondary agent, and submit a request.
3. The team gets an email with Approve and Decline links. The first approval locks the slot.
4. The agent, the secondary agent (if any) and the team get a confirmation email (with access details and a calendar invite). A reminder goes out at 9:00 AM Central the day before.

**Half hours (Dec 2026).** Open houses start and end on the hour or half hour. Times are stored as hours of the day in Central time with a .5 for the half hour (`from: 13.5` is 1:30 PM; `STEP`, `onStep`, `fmtHour` in `netlify/lib/time.mjs`); requests made before Dec 2026 are all on the hour. Every time picker works in half hours: the agent's timeline (a 44px row per half hour; a tap picks an hour from that time), the Admin Console's Add a request, and Change the time on a request's page. Repliers open houses block the half hours they touch.

**Secondary agent (Dec 2026).** A request can name a secondary agent who hosts with the agent who asked for it: `r.secondary = { email, name }` (rules in `netlify/lib/requests.mjs`). Agents pick from `/api/agents` (agents who have requested or signed the agreement, plus the agent roster); the team can also type anyone in Add a request. The secondary agent gets the Confirmed, Reminder, Updated and Cancelled emails and is a guest on the calendar invite, and sees the open house on My Requests (read-only). Feedback stays with the hosting agent: the secondary agent isn't asked for it, can't send it and doesn't see it, and can't ask to cancel. The Requests list, an agent's page, the Agents tab, the Feedback tab, the reports and the CSV exports all show the secondary agent; Report by Agent counts their open houses as secondary too, with Feedback left counting only the ones they hosted.
5. The MLS bot enters the open house on NTREIS Matrix, and keeps it in step when the team changes or cancels it (see `docs/MLS_AUTOMATION.md`). Off by default.

Live site: https://open-house.synergyrealtors.com/ (Netlify, deploys automatically from `main`).

## Architecture

| Piece | Where | Notes |
|-------|-------|-------|
| Static front end | `open-house/portal/` | Plain HTML/CSS/JS. Netlify publishes this folder. |
| API | `netlify/functions/` | Netlify Functions (v2, ES modules). Routes are set with `config.path`. |
| Shared code | `netlify/lib/` | Kept out of `functions/` on purpose (see "Pitfalls"). |
| Email templates | `open-house/emails/*.html` | Bundled into `netlify/lib/templates.generated.mjs` by `scripts/build-templates.mjs`. |
| Storage | Netlify Blobs | Requests, per-listing team info, access list, cutoff setting. |
| Email | Resend | Sends from `openhouse@synergyrealtors.com` (domain verified). |
| Listings | Repliers API (read-only) | See "Open issues". |
| Sign-in | Google Identity Services | Verified on the server; signed HttpOnly session cookie. |

`netlify.toml` and `package.json` live at the repo root, because Netlify builds from the repo root (publish directory `open-house/portal`).

## Pages

| Path | Who | Purpose |
|------|-----|---------|
| `/` | Signed-in agents | "This weekend", the page agents land on: browse published listings (Priority first, then highest price first), request a time. A home's details open with a gallery of up to 5 of its photos: swipe on phones, arrows on desktop, "2 / 5" to show where you are. |
| `/my-open-houses/` | Signed-in agents | "My Requests" (called "My open houses" until Oct 2026; the address is unchanged): every George & Noonan open house the agent has asked to host, upcoming and history, with "Request cancellation". |
| `/inventory/` | Team | Redirects to the Admin Console's Listings tab (`/admin/#listings`), where the team publishes listings, sets Priority, edits instructions and access details, and admins add homes that aren't on the MLS yet. |
| `/respond/?id=...` | Team | The confirmation page: confirm or decline a request, or answer an agent's cancellation request. Confirming a home on the MLS needs one of two choices: "Submitted manually" or "Schedule Open House with AI Agent" (Start, then live progress; needs MLS automation on). Once confirmed, a 5-second countdown goes to the Open House Portal. After approval: MLS status and screenshot, change the time, cancel, retry a failed MLS job, history. "← Back" returns to the page that opened it (or the Admin Console's Requests list, when opened from an email). |
| `/admin/` | Team; Agents and Settings tabs for admins (`ADMIN_EMAILS`) | Admin Console. Requests: a time frame by open house date (This week by default, This month, This year, All time, or a custom range with date pickers) sets the stat cards (Requests, Waiting for a decision, Approved, Agents) and the list. Requests and cancellation requests waiting for a decision are pinned at the top of the one list whatever the time frame, with a Review button; status chips and search narrow the list. Filters are kept for the browser tab. Every request shows its MLS status and an "MLS status" link; Cancel for upcoming approved open houses. An agent's page (from Agents or an agent's name) has their stats and every open house they've requested, with a photo of each home, a search by address or MLS#, and pages like the Requests list. Also weekend listings (with the date and time Repliers data was last updated), agent access. Settings (admins) is split into sections picked from a menu, a list down the side on wide screens and a row of buttons on phones: Requests (the weekly close), Emails, Texts, Calendar and View Logs, each at its own link (`#settings/calendar`; `#settings` opens Requests). |

## Features

**Sign-in and access control**
- Google sign-in. Access is deny-by-default: a person can sign in only if their email address, or their email domain, is on the allowlist (or they are an admin).
- Admins manage the list at `/admin/`. Removing someone ends their access immediately (the list is re-checked on every request).
- Subdomains and look-alike domains do not match an allowed domain.
- A sign-in lasts 90 days on that phone or computer, and starts over at 90 days whenever they come back (`/api/me` renews the cookie at most once a day; `renewedSession` in shared.mjs). Sign-ins from before Nov 19, 2026 lasted 7 days and are renewed on the next visit. Private browsing tabs forget the sign-in when they close.
- **Sign-ins** (admins; Settings > View Logs (`#settings/logs`) opens it at `/admin/#signins`, which has no link in the top bar): each time someone signs in, is turned away (not on the access list, or Google hasn't verified the email), fails Google's token check, or signs out, newest first, with the device and browser ("iPhone · Safari", read from the user agent) and the page they were on. Filter by what happened and search by name or email. One blob per event in `open-house-signins` (`signin/<ms>-<random>`), kept a year (`/api/admin/signins`, signins.mjs). An error on Google's own page never reaches the site, so it can't be listed.

**Support and Referral Agreement (DocuSeal)**
- Agents sign the George & Noonan Support and Referral Agreement once before they can use the portal. Until they do, every agent page shows only the agreement step, and the agent API (`/api/listings`, `/api/requests`, `/api/requests/cancel-request`) answers 403 `agreement_required`. The team (admins and `TEAM_EMAILS`) doesn't sign.
- "Read and sign" opens the agreement on DocuSeal (the agent's name is filled in; they can correct it), and DocuSeal sends them back to the page they started from. The portal then asks DocuSeal whether that agent completed it and records the signature with DocuSeal's own time of signing (`signedAt`). DocuSeal's webhook (`/api/agreement/webhook`) records it too, for agents who don't come back. Neither trusts the browser or the webhook body: the signature is looked up in DocuSeal.
- An agent who leaves partway sees "Continue signing" (the same DocuSeal form). An agent who declines can start again.
- Records live in Netlify Blobs (`open-house-agreements`, `agreement/<email>`). The Admin Console's Agents list has an Agreement column (Signed with the date and time and a link to the signed copy, Started, Declined, Not signed, or Not needed for the team), and an agent's page says when they signed. The signed copy is fetched from DocuSeal each time.
- It's on only while `DOCUSEAL_API_KEY` and `DOCUSEAL_TEMPLATE_ID` are set. Code: `netlify/lib/agreement.mjs`, `netlify/functions/agreement*.mjs`, `portal/auth.js`.

**Changes and cancellations**
- Agents can't cancel on their own. They send a cancellation request for their own pending or approved request until the open house starts (the weekly cutoff doesn't apply). The team gets an email like a new booking and approves the cancellation or keeps the open house. Time changes go through the team.
- The team can change the date or hours of an approved open house, or cancel it, from the request page (cancel also from the Admin Console). The agent gets an Updated email with a calendar invite that updates the same event, or a calendar cancellation (with the Google calendar on, Google moves or removes the event instead; see below). The reminder is re-sent for a new date.
- Every action and every MLS bot result is logged (Netlify Blobs store `open-house-audit`) and shown as History on the request page.

**Requests and email**
- Submitting a request sends template 1 (Request Received) to `team@georgeandnoonan.com` and template 2 (Request Sent) to the agent.
- Approval sends template 3 (Confirmed) to the agent and the team with an `open-house.ics` attachment. Decline sends a short plain note to the agent.
- **G&N Open Houses Google calendar** (`netlify/lib/gcal.mjs`; off until `GOOGLE_CALENDAR_KEY` is set; setup in `docs/GOOGLE_CALENDAR.md`): each approved open house still to come goes on the team's shared "G&N Open Houses" calendar, titled "Open house: 200 Murano Place, Southlake (Darby)", with the hosting and secondary agents as guests. Google emails them the invitation, moves the event when the team changes the time, updates the guests when the secondary agent changes, and removes it on cancellation (with email confirmations off for a request, Google emails nobody). The event has no access details. The Confirmed, Updated, Cancelled and secondary agent emails then carry no `.ics` file and say Google has it. If Google turns a change down, those emails carry the `.ics` as before, the request's History says why ("Calendar not updated"), and the team gets "Action needed: calendar not updated". The portal signs in with a service account allowed, by domain-wide delegation in the synergyrealtors.com Workspace, to act as admin@synergyrealtors.com (owner of the calendar) with the scope `calendar.events`. The event keeps the open house's calendar UID (`<id>@open-house.synergyrealtors.com`), and its id is saved on the request (`calendar`). Open houses that already ended are left alone. **Settings > Calendar** shows whether it's on and checks the connection without changing anything (`/api/admin/calendar`).
- The calendar file (`.ics`, when the Google calendar is off or didn't take a change) names the George & Noonan Team (team@georgeandnoonan.com) as organizer and lists it as a guest beside the agent. team@georgeandnoonan.com also gets every email that carries the event (Confirmed, Updated, Cancelled), whatever `TEAM_EMAIL` is set to (`TEAM_CALENDAR` in `netlify/lib/email.mjs`).
- Every home's instructions end with "Please text the George & Noonan Team once you enter the home and when you leave." on the portal and in the Confirmed and Reminder emails (`STANDARD_INSTR` in `netlify/lib/listings.mjs`); the Admin Console notes it under each home's instructions.
- Reminder (template 4) runs from a scheduled function that runs every 30 minutes and sends at 9:00 AM Central the day before.
- Feedback Request (template 5) goes to the hosting agent from the same job as the open house ends, with a Leave feedback button; if no feedback has come in 3 hours after the end, the same template goes once more as a reminder. Open houses that ended more than 3 days ago are never emailed about (`feedbackStep` in `netlify/lib/feedback.mjs`). When the agent sends feedback, the Feedback received email goes to team@georgeandnoonan.com, not the `TEAM_EMAIL` inbox (`FEEDBACK_TO` in `netlify/lib/email.mjs`; `FEEDBACK_EMAIL` overrides it).
- Texts (`netlify/lib/texts.mjs`): the Reminder, Feedback request and Feedback reminder emails to the agent are each followed by a short text from the team's Quo number, (817) 410-8769, through Quo's API (`QUO_API_KEY` in Netlify; off without it). The agent's mobile number comes from the agent roster: active agents with a phone from the AGENTS tab of the team's "SYNERGY Database" Google Sheet, loaded by hand into the `open-house-agents` store (`roster`), matched by work or personal email, else by a name only one agent has. Access details are never texted. Each text sent or failed is noted in the request's History. Quo handles STOP replies; replies go to the Quo inbox. **Settings > Texts** shows the texts and whether they're on, and "Text these to me" sends the samples to the signed-in admin's roster number (`/api/admin/texts`).
- Access details (gate, lockbox, alarm codes) are stored server-side and appear only in the Confirmed and Reminder emails, never in the browser or request emails.
- Overlapping hours are blocked for the same agent and listing, and against any approved request or open house already on the MLS. Agents can have up to 12 open requests.

**Weekly schedule**
- Weeks run Monday to Sunday and are calculated automatically (`getWeek` in week.mjs). Agents can request any day the home allows that's still ahead: today while an hour can still start, and the days after it (`openDays`). The booking page's headline says "this weekend" while only weekend days are offered and "this week" otherwise; a home whose days have all passed this week isn't listed.
- Request cutoff is an admin setting: a weekly on/off switch with a chosen day and time (Central). Default is on, Friday 5:00 PM. When off, requests stay open until Sunday 7:00 PM and the "Requests close..." message is hidden on the portal.
- When the cutoff passes, agents see the next week. Publishing and Priority reset each week; days, instructions and access details stay with the home.
- Pending requests expire once their week's cutoff passes. No one can request an hour that has already passed.

**Inventory** (Admin Console, Listings tab)
- Tabs: All homes, Published and Unpublished, each with its count. Every card has a Published or Unpublished badge.
- **Publish this week** controls which listings agents see. **Open house days** (Mon to Sun buttons) are the days the seller allows; Saturday and Sunday by default.
- Notes about Instructions and Access details sit behind an "i" beside each label (hover, keyboard focus, or a tap on phones). A home that has hosted shows "9 open houses · 2 with feedback" as links to its history on the Feedback tab.
- **Priority** puts a listing first and highlights its card (blue border and glow, "Priority" badge, same card size). Resets weekly.
- **Vacant** marks a home no one is living in (no occupants). Agents see a "Vacant" tag on the listing's card and in its details. A tooltip explains it in both places: hover or keyboard focus, and a tap in the details on phones. Stays with the home from week to week.
- Changes save automatically (switches right away, text after a short pause) and a toast confirms each save. There is no Save button.
- **Add a request** (team, on Requests): for an agent who asked the team directly. Pick who's hosting (anyone who has requested or hosted an open house or signed the agreement, or someone else by name and email), the home (published homes first, but any home), a day the seller allows from today to the end of the week three weeks out (the weekly cutoff doesn't apply) and the hours on the same day view as the agent portal. "Auto-Approve Showing Request" is on by default: the request is approved as it's added, the same way as the Approve button (a home on the MLS needs "Submitted manually" or the AI agent), and the agent gets the Confirmed email and calendar invite. Under it, "Send Email Confirmations" (on by default) can be unticked to approve without emailing anyone: not the agent, the team or the team calendar, now or when the AI agent finishes (`sendEmails: false` on the request; reminders and later changes still email). Unticked Auto-Approve, it waits under "Waiting for a decision" and nobody is emailed. Either way its hours are held from the start (`addedBy` on the request; `holdsSlot`), so agents see them as Booked, and a waiting one doesn't expire at the cutoff, only once its day has passed.
- **Feedback** (Feedback tab): every home that has hosted, filtered by Active (on Listings now), Past or All, Active first. A home's page lists every open house with the agent's answers (All / With feedback / No feedback). An open house without feedback has **Leave Feedback**, where the team enters what the agent told them (same questions and photos, plus a broker flag; saved with `enteredBy`, nobody emailed), **Email [agent] a reminder** (the feedback reminder email; at most one per 5 minutes; `feedbackReminders` on the request) and, when texts are on and the agent roster has the agent's number, **Text [agent] a reminder** (the feedback reminder text through Quo; at most one per 5 minutes; `feedbackTexts`; an agent who replied STOP can't be texted). Either one counts as the reminders job's reminder. Both feedback forms (the agent's and the team's) ask for Groups (how many groups came; stored as `visitors`, which counted guests before Nov 10, 2026), Level of Interest and Price, then what guests liked and didn't like (one of them once any groups came), additional feedback and notes for the team; required fields have a red *.
- **Settings > Emails** (admins): every email the platform sends (request, approved, declined, reminder, feedback requested and received, changes and cancellations, MLS alerts), with who gets it, when, the subject, and a preview built by the real email code from a sample open house (`/api/admin/emails`, email-previews.mjs). Nothing is sent: `capture()` in email.mjs keeps the messages, scoped to that request.
- **Agents and access** (admins, Agents tab): everyone who can sign in, has requested or hosted an open house, or signed the agreement, newest request first. Each row has an **Agent status** picked by hand (Active by default, Past, Not an agent; `netlify/lib/agent-status.mjs`, one `agent-status` record in the `open-house` store holding only the non-Active people), how they get in (Admin, Team, Added here, Set in Netlify, @domain, Revoked or No access), the agreement, their listing limit, requests and last request. Filters for status (Active by default, so Past agents and people who aren't agents stay out of the way), last request (30 days, 90 days, 12 months, over a year, never), agreement, access, and a search by name or email; kept for the browser tab, with "Showing X of Y" and Reset filters. **Revoke** (Dec 2026, in place of Remove) turns someone away: they're signed out on their next click and can't sign in, even at an allowed domain, while they stay on the list with their open houses, feedback and history; **Restore** lets them back in, as does adding the email again. Admins (`ADMIN_EMAILS`) can't be revoked; take them out of Netlify first. Revoked emails are the `revoked` list beside `emails` and `domains` in the `access` record, checked by `isAllowed` (shared.mjs).
- **Homes not on the MLS yet** (admins): "Add a home" takes the address, price, bedrooms, bathrooms and square feet, then photos (resized in the browser; the first is the cover). These homes work like any listing (publish, Priority, instructions, access details, requests) and show "Coming soon" to agents. Their requests aren't sent to the MLS bot, and approving one doesn't ask for the "entered on the MLS" tick. Stored in Netlify Blobs (`open-house-homes`, photos in `open-house-home-photos`, served publicly by `/api/home-photo` so emails can show them).
- **Linking:** once the home is on the MLS, its card suggests the MLS listing at the same address (or the team picks one). Linking moves the home's settings, instructions, access details and requests to the MLS number, and approved open houses then go to the MLS bot (or, with automation off, the team is told which to enter by hand).
- Four listings are built in as a fallback (2006 Nighthawk Court, 6900 Rockingham Court, 69 Cortes Drive, 441 Watermere Drive) and always appear in the inventory list. Live Repliers data replaces them when it returns the same MLS number.

**Design**
- Top navigation bar on every signed-in page (`nav.js`, `nav.css`): logo with "OPEN HOUSE PORTAL" or "ADMIN CONSOLE" beneath, page links with the current page underlined, and a round avatar with the signed-in person's initials, which opens a small menu with their name, email, Appearance (Light, Dark or Auto) and Sign out. The look is saved on their account (`open-house-profiles` store, `profile/<email>`, via `/api/profile`; profile.mjs) and `/api/me` returns it on every page, so it follows them to other devices and through signing out. Auto, the default, follows the device. A copy in the browser (`ohTheme` in localStorage) lets each page's `<head>` set `<html data-theme>` before it paints; every page's colors check `data-theme` before the device setting. Wider than 900px the logo, links and avatar stay on one line. Agents see This weekend, My Requests and (for the team) Admin Console; the Admin Console shows Requests, Feedback, Listings, Reporting, Agents and Settings (the last two for admins) and Agent portal. Up to 900px the links fold into a hamburger menu, next to the avatar, that slides open and closed. A white logo variant is used in dark mode.
- Admin Console tables (Requests, Agents, an agent's open houses, Reporting, the Sign-in log; `admin/tables.js`, any `<table data-tkey>`): drag a heading's right edge to make a column wider or narrower, and the Columns button at the end of the heading row shows or hides columns (one always stays). Each person's settings are saved on their account (`tables` in their profile, POST `/api/profile { table, hidden, widths }` or `{ table, reset: true }`, team only) and come back with `/api/me`. Phones show rows as cards: no dragging there, but hidden columns stay hidden.
- Mobile responsive; admin settings autosave with toast confirmations.
- Confirmations and questions (cancel, remove, link, a cancellation reason) open the site's own dialog (`dialog.js`, `dialog.css`) instead of the browser's boxes.
- Addresses read street and city everywhere ("200 Murano Place, Southlake"), including email subjects and the calendar event title.
- Status labels match across old and new open houses: past approved open houses read "Approved", not "Hosted".
- Shared links show `og-image.jpg` (1200×630): the logo and "OPEN HOUSE / REQUEST THIS WEEKEND" in white over a modern home under a blue sky. The icons take the same look, white on that sky's blue gradient: the browser tab uses `favicon.png` (the logo's ampersand, 96×96, with `favicon.ico` at 16/32/48 for crawlers), and home screens and link previews use `apple-touch-icon.png` (G&N, 180×180). The page tags carry `?v=2` so browsers and link previews drop the old images; bump it when the images change again.

## Configuration (Netlify environment variables)

| Variable | Required | Purpose |
|----------|----------|---------|
| `GOOGLE_CLIENT_ID` | Yes | Google OAuth Web client ID. Authorized JavaScript origin: `https://open-house.synergyrealtors.com`. |
| `SESSION_SECRET` | Yes | 32+ random characters; signs the login cookie. Mark as secret. |
| `ADMIN_EMAILS` | Yes | Comma-separated admins. Always allowed to sign in. |
| `RESEND_API_KEY` | Yes | Sends email. |
| `REPLIERS_API_KEY` | Yes | Read-only Repliers access. |
| `ALLOWED_DOMAINS`, `ALLOWED_EMAILS` | No | Starting allowlist entries (admins can also manage the list at `/admin/`). |
| `TEAM_EMAIL` | No | Team inbox(es) that receive request emails. Defaults to `team@georgeandnoonan.com`. |
| `FEEDBACK_EMAIL` | No | Inbox(es) that receive agents' open house feedback, whatever `TEAM_EMAIL` is. Defaults to `team@georgeandnoonan.com`. |
| `TEAM_EMAILS` | No | Extra people allowed to use `/inventory/` and approve requests. |
| `MLS_BOOKING_MODE` | No | `off` (default), `dry_run` or `live`. See `docs/MLS_AUTOMATION.md`. |
| `GROKBOT_WEBHOOK_URL` | For MLS automation | Where MLS jobs are sent: Grokbot's Cursor automation webhook. |
| `GROKBOT_WEBHOOK_TOKEN` | For MLS automation | The `crsr_…` Bearer token for that webhook. Mark as secret. |
| `MLS_WEBHOOK_SECRET` | For MLS automation | 32+ random characters; stays on Netlify. Makes each job's one-time callback token and signs outgoing jobs. Mark as secret. |
| `DOCUSEAL_API_KEY` | For the agreement | DocuSeal API key (DocuSeal, Settings, API). Mark as secret. With this and the template ID set, agents must sign the agreement. |
| `DOCUSEAL_TEMPLATE_ID` | For the agreement | The DocuSeal template "G&N Support and Referral Agreement" (6672249). Its signer role must be `Cooperating Agent`, with a text field `Agent Name`. |
| `DOCUSEAL_WEBHOOK_SECRET` | No | 32+ random characters. Set the same value as the DocuSeal webhook's secret, header `X-OH-Webhook-Secret`. |
| `DOCUSEAL_API_URL` | No | `https://api.docuseal.com` by default; `https://api.docuseal.eu` for DocuSeal's EU cloud. |
| `GOOGLE_CALENDAR_KEY` | For the Google calendar | The whole contents of the Google service account's JSON key file. Mark as secret. With it set, approved open houses go on G&N Open Houses with the agents as guests. See `docs/GOOGLE_CALENDAR.md`. |
| `GOOGLE_CALENDAR_USER` | No | The Workspace user the service account acts as. `admin@synergyrealtors.com` by default; must be able to make changes to the calendar. |
| `GOOGLE_CALENDAR_ID` | No | Another calendar's ID to use instead of G&N Open Houses. |

## API routes

`/api/config`, `/api/me`, `/api/profile`, `/api/agents`, `/api/auth/google`, `/api/auth/logout`, `/api/listings`, `/api/requests`, `/api/requests/cancel-request`, `/api/team/requests`, `/api/team/new-request`, `/api/respond`, `/api/manage`, `/api/ics`, `/api/inventory/listings`, `/api/admin/homes`, `/api/home-photo`, `/api/admin/access` (GET; PUT `{ emails, domains }`; POST `{ action: "revoke" | "restore" | "status", email, status }`), `/api/admin/settings`, `/api/admin/emails`, `/api/admin/texts`, `/api/admin/calendar`, `/api/team/feedback`, `/api/feedback`, `/api/feedback-photo`, `/api/mls/callback`, `/api/mls/screenshot`, `/api/agreement`, `/api/agreement/webhook`, `/api/admin/agreements`. Scheduled jobs: `reminders` (every 30 minutes, on the hour and half hour) and `mls-sync` (every minute).

## Testing and deployment

- Run `npm test` (50 tests, including the agreement step against a stand-in DocuSeal, MLS sync, webhook signing, change and cancel rules, and calendar updates; the original 9: allowlist rules, session cookie signing, overlap rules, time helpers, weekend and cutoff logic, Repliers field mapping).
- After editing a file in `open-house/emails/`, run `npm run build:templates` (Netlify also runs it on each build).
- Push to `main` to deploy. Functions take about a minute longer than static files to appear.

## Pitfalls we hit

- Anything in `netlify/functions/` is deployed as a function, and function names may contain only letters, numbers, hyphens and underscores. A test file there (`access.test.mjs`) failed the whole build, so tests live in `test/` and shared code in `netlify/lib/`.
- A `netlify.toml` inside a subfolder is ignored when Netlify builds from the repo root. Keep it at the root.
- The old logo URL used in the email templates returned 404; templates now load the logo from `https://open-house.synergyrealtors.com/gn-logo.png`.

## Open issues and next steps

1. **The Repliers account has no current data for Troy and Lucy.** The agent filter now works (Repliers stores MLS agent IDs zero-padded: `0492946`, `0560617`; `agent=` accepts them), but the account returns zero active listings for them. It has only four old, sold or terminated condo listings. The whole feed is a snapshot last updated 2026-07-31, and known homes (such as 441 Watermere Drive and 2006 Nighthawk Court) are not in it. Ask Repliers whether this key is a sandbox or sample dataset and request a key tied to the live NTREIS feed. `/inventory/` shows a warning when the feed is more than 3 days old. Until then only the four built-in listings appear.
2. **Open house data is only partly verified.** The code reads an `openHouse` array (`date`, `startTime`, `endTime`, `type`, `status`). Times are UTC and are converted to Central; Deleted and cancelled entries are ignored. Verified against sample data, not against a current listing.
3. **MLS entry is manual until the bot is live.** Repliers is read-only. With `MLS_BOOKING_MODE=off` the team enters approved open houses by hand; the approve page requires them to confirm they did. The bot integration is built on the portal side (`docs/MLS_AUTOMATION.md`); the bot's webhook receiver still needs building, then a dry run.
4. **Not yet built:** an email to agents when a request expires unanswered; a dedicated Declined template (currently a plain message); a restriction limiting requests to a Synergy roster beyond the Google allowlist; the Repliers photo CDN path for built-in listings is unverified.
5. **End-to-end check still worth doing:** submit a real request, approve it, and confirm the Confirmed email, calendar invite and (the next morning) the Reminder arrive and look correct, including the logo.
6. **No team list of approved open houses yet.** The team reaches a request's page from its email link. A dashboard listing every request (with MLS status) is the next step for the admin area.
7. **Cutoff is global.** It repeats weekly; there is no per-week override.
8. **Some MLS map pins are wrong.** The agent portal's "View location" map uses the MLS coordinates from Repliers (emails link to the address). Checked Oct 24 2026: 125 Murano Place is about 15 km off and 200 Murano Place about 3.5 km off (Google has both addresses right, in Carillon Parc); every other listing is within about 0.3 km. New streets Google doesn't know yet (the Westlake Entrada homes on Edson, Otter, Molly and Ellis, and 1920 Serendipity Court) carry subdivision placeholder pins that several homes share. The pin can be corrected on the MLS listing itself, which also fixes it on every site that uses MLS data.

## Decisions worth remembering

- Approve and Decline links open a confirmation page (requiring team sign-in) rather than acting on a plain link click, so email scanners that prefetch links cannot approve a request.
- The browser never receives access details. Listing instructions are shown to agents; access details are not.
- Weekly resets (publishing, Priority) were chosen so stale settings do not carry into the next weekend. Instructions and access details belong to the home and carry over.
- Team-added homes are linked to their MLS listing by a person (one click on the suggested match), not automatically, because linking moves requests and access details.

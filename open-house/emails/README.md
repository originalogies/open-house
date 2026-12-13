# Open house email templates

All emails send from openhouse@mail.synergyrealtors.com. Merge fields use `{{double_braces}}` (Handlebars syntax).

| # | Template | Sent to | Trigger | Subject |
|---|----------|---------|---------|---------|
| 1 | Request Received | gn-team@ | Agent submits a request | Open house request: {{address}}, {{day_name}} {{date}}, {{time_range}} |
| 2 | Request Sent | Requesting agent | Agent submits a request | Request sent: open house at {{address}}, {{day_name}} {{date}} |
| 3 | Request Confirmed | Agent + gn-team@ | First approval, after MLS entry is verified | Confirmed: open house at {{address}}, {{day_name}} {{date}}, {{time_range}} |
| 4 | Open House Reminder | Agent + gn-team@ | Day before at 9:00 AM CT | Reminder: open house at {{address}} {{relative_day}}, {{time_range}} |
| 5 | Feedback Request | Hosting agent | As an approved open house ends (only within 3 days of it) | How did your open house at {{address}} go? |
| 5 | Feedback Reminder (same template, `is_reminder`) | Hosting agent | Once, 3 hours after it ends if no feedback yet, or when the team presses "Email a reminder" | Reminder: how did your open house at {{address}} go? |

| 6 | Notice | Varies | Every other email: time changed, cancelled, secondary agent and hosting agent changes, declined, withdrawn, cancellation requests, the team's alerts and the team's copy of feedback | Set in `netlify/lib/email.mjs` |

Template 6 is one layout shared by every email that isn't 1 to 5, so they all look like the Confirmed email (logo, heading, photo, details table). Its subject, recipients and wording are in `netlify/lib/email.mjs` (`notice()` and the `send...` functions that call it); a new email should use it rather than plain HTML.

The reminders job runs on the hour and half hour, which is when open houses end, so the feedback request goes out as the open house ends. The team's copy of an agent's feedback uses template 6:

| Email | Sent to | Trigger | Subject |
|-------|---------|---------|---------|
| Feedback received | gn-team@ | Agent sends feedback at /feedback/ | Open house feedback: {{address}}, {{day_name}} {{date}} (starts "⚠ Flagged for broker:" when flagged) |

## Merge fields

Listing: `address`, `city`, `zip`, `mls_number`, `list_price`, `photo_url`, `map_url`, `listing_url`

- `photo_url` is the listing photo cropped to a 3:2 landscape (1072×715) by Netlify's image CDN, so a portrait photo doesn't run tall; the templates show it at 536×357.
- `map_url` is a Google Maps search for the address. The address in each template's Property row links to it.

Request: `request_id`, `day_name`, `date`, `time_range`, `received_at`, `agent_notes`, `other_requests`, `relative_day` ("tomorrow"), `arrival_time` (start minus 30 minutes)

Agent: `agent_name`, `agent_first_name`, `agent_phone` (only on older requests; the form no longer asks for it), `agent_email`

Secondary agent: `secondary_name`, `secondary_email` (empty when the request has none; templates 1 to 4 show a Secondary agent row only when it's set). The secondary agent is sent templates 3 and 4, and the Updated and Cancelled emails, with the hosting agent.

Approval: `approve_url`, `decline_url`, `approver_name`, `approved_at`, `ics_url` (empty when the open house is on the team's Google calendar), `google_calendar` (true then: Google sends the invitation, so the email says so instead of attaching a calendar file)

Feedback (template 5): `feedback_url` (the agent's feedback form for this open house), `is_reminder` (true for the reminder)

Instructions: `instructions` (list of general notes), `access_details` (gate, lockbox and alarm codes)

## Rules

- `access_details` appears only in templates 3 and 4. Never include it in 1 or 2.
- `approve_url` and `decline_url` must be single-use, signed links tied to the approver's roster email.
- Attach `open-house.ics` to template 3.

## Logo

All six templates use the George & Noonan logo (`gn-logo.png`, included here). The templates load it from https://open-house.synergyrealtors.com/gn-logo.png (the copy in `portal/`). If you host it elsewhere, update the `src` in each template and rerun `npm run build:templates`.

## Texts

The Reminder (4), Feedback Request and Feedback Reminder (5) emails to the agent are each followed by a short text from the team's Quo number, (817) 410-8769, when `QUO_API_KEY` is set in Netlify and the agent roster has the agent's mobile number. The wording is in `TEXTS` in `netlify/lib/texts.mjs`; the Admin Console shows it under Settings > Texts. Access details are never texted.

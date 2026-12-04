# G&N Open Houses calendar: setup

When this is set up, each open house the team approves goes on the shared **G&N Open Houses** Google calendar, with the hosting agent and the secondary agent as guests. Google emails them the invitation, and updates or removes the event when the team changes the time, changes the secondary agent or cancels. The portal's emails then carry no calendar file, so nothing lands on admin@synergyrealtors.com's own calendar anymore.

Until it's set up, the portal works as before: the emails carry a calendar file (`open-house.ics`).

It takes about 10 minutes, in three places. You need to be signed in as **admin@synergyrealtors.com** (a super admin of the synergyrealtors.com Google Workspace).

## 1. Google Cloud: create the service account and its key

A service account is a login for the portal itself. It does nothing until step 2 allows it.

1. Open [console.cloud.google.com](https://console.cloud.google.com). In the project picker at the top, choose the project that holds the portal's Google sign-in. Any project works, but keeping it with the sign-in is tidier.
2. Go to **APIs & Services > Library**, search for **Google Calendar API**, open it and click **Enable**.
3. Go to **IAM & Admin > Service Accounts** and click **Create service account**.
   - Name: `Open house calendar`
   - Click **Create and continue**, skip the two optional steps, and click **Done**.
4. Click the new service account, open the **Keys** tab, and choose **Add key > Create new key > JSON > Create**. A `.json` file downloads. Treat it like a password.
   - If Google says key creation is disabled by an organization policy: go to **IAM & Admin > Organization Policies**, open **Disable service account key creation** (`iam.disableServiceAccountKeyCreation`), click **Manage policy**, choose **Override parent's policy**, add a rule set to **Off** for this project, and save. Then try the key again.
5. Back on the service account's **Details** tab, copy the **Unique ID** (a long number). That's the client ID for the next step.

## 2. Google Admin console: let it act as admin@ on calendars

1. Open [admin.google.com](https://admin.google.com) and go to **Security > Access and data control > API controls**.
2. At the bottom, click **Manage Domain Wide Delegation**, then **Add new**.
3. **Client ID**: paste the Unique ID from step 1.5.
4. **OAuth scopes**: `https://www.googleapis.com/auth/calendar.events`
5. Click **Authorize**. It usually works within a few minutes. Google says it can take up to 24 hours.

This lets whoever holds the key add, change and remove calendar events as any synergyrealtors.com user. It can't read email, files or anything else. The portal itself only acts as admin@synergyrealtors.com, and only on G&N Open Houses, but the permission is wider than that, so keep the key secret. To switch it off at any time, delete the entry here or delete the key in Google Cloud.

## 3. Netlify: add the key and redeploy

1. Open the **gn-open-houses** site in [app.netlify.com](https://app.netlify.com) and go to **Site configuration > Environment variables > Add a variable**.
2. Key: `GOOGLE_CALENDAR_KEY`. Value: open the downloaded `.json` file in TextEdit, select all, copy, and paste it in. Tick **Contains secret values**, and make sure the **Functions** scope is included.
3. Click **Deploys > Trigger deploy > Deploy site**. A new environment variable takes effect only after a deploy.
4. Delete the `.json` file from your Downloads folder. Netlify has it now.

## 4. Check it

In the Admin Console, open **Settings > Calendar**. It should say **On**. Click **Check the connection**:

- "Connected: G&N Open Houses, with permission to make changes." means you're done.
- Anything else says what to fix. The usual one right after setup is that Google hasn't applied step 2 yet: wait a few minutes and check again.

The check only reads the calendar. Nothing is added or emailed.

## What changes after

- **Approving** puts the open house on G&N Open Houses as "Open house: 200 Murano Place, Southlake (Darby)", with the agents as guests. The event has the address, hours, the agents and the MLS number. It has no access details, since anyone who can see the calendar can see the event.
- **Changing the time, the secondary agent, or cancelling** updates the same event. Google emails the agents about each change, and the portal still sends its own Updated or Cancelled email with the details.
- **Email confirmations off** for a request (Add a request): it still goes on the calendar, but Google emails nobody.
- **If Google turns a change down**: the request still saves. The agents' emails carry the calendar file as before, the request's History shows "Calendar not updated" with the reason, and the team gets an "Action needed: calendar not updated" email. Fix the calendar by hand.
- **Open houses approved before it was on** stay as they are on the calendar. If one of those is changed or cancelled later, the portal updates its own event for it, and it may show twice next to a copy someone made by hand. Delete the hand-made copy.
- Lucy, Troy, Isabella and admin@ aren't invited as guests the way the hand-made events were. Anyone who should see every open house needs the G&N Open Houses calendar shared with them (in Google Calendar: the calendar's **Settings and sharing**).

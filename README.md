# Marvin the Middle Manager

## Safe Space (disabled until configured)

Run one Marvin instance per database. Register commands with `npm run register`. Test in a staging guild before handling sensitive topics. Create three separate ordinary text channels and three distinct roles. Give Marvin View Channel, Read Message History and Send Messages in each, plus Create Private Threads, Manage Threads and Send Messages in Threads on the parent. Give all three roles view/history and thread sending on the parent; deny ordinary posting and thread creation there. Give the access role panel view/history. Hide notices from everyone except Marvin, Listeners and moderators using role overwrites. Only trusted moderators and Marvin should have Manage Threads there on the parent. Administrators bypass restrictions. Audit combined roles, other bots, webhooks, integrations and overrides after permission changes; removing a role does not revoke existing Discord memberships.

An administrator runs `/marvin` → Safe Space → Full setup with access, listener, moderator, parent, notices and panel. Close active spaces before reconfiguration. Listeners opt in with `/safe-space availability available:true`; false stops new claims and targeted DMs without removing existing membership. Open notices are readable even off duty. Specific requests use a DM and `/safe-space accept id` inside the originating server. Moderators must monitor My Tools → Moderator Queue or `/safe-space queue` (first 20 outstanding items). Requesters and joined Listeners can ask for moderator help. Use `/marvin` → Safe Space → Staff alerts for generic alerts with a private queue button. Deny View Channel to @everyone and allow only configured moderator roles and Marvin. Omit channel to disable alerts. Check the queue even if delivery fails. Never promise an immediate response. Closed DMs can prevent delivery. Use dedicated, non-privileged Listener accounts. New participants can read previous messages. Removal or leaving cancels outstanding Listener invitations; request another to reopen matching. Lock ends the space like close. If a claim is interrupted, inspect membership and remove the reserved Listener or close before retrying. Marvin closes records for deleted threads automatically. Refresh Open spaces to reconcile any missed deletions.

SQLite keeps guild settings and volunteer opt-ins until changed, and one active space per requester per guild. Pending support categories, preset warning labels and targeted IDs route matching until acceptance or cancellation. Notice IDs and consent generations prevent stale joins. Assistance flags last until handled or closed. Closure clears participants and routing data; request ID, guild, requester, thread, status and dates remain until staff purge the record. Secure the database and backups. Discord retains DMs, notices if cleanup fails, and archived conversations independently. Marvin does not read, log or forward conversation text. Verify with separate ordinary accounts, not administrator accounts: check private visibility, invitation restrictions, concurrent claims, removal, restart and archived access.

A restart-safe Discord bot that runs a weekly movie night without routine admin work:

- accepts multiple nominations per member, up to the ballot-wide limit;
- posts a private, changeable ballot;
- randomly resolves ties and reports that it did so;
- announces the winner;
- creates a Discord Scheduled Event for the winning movie;
- pins a self-service button that lets members join or leave the configured notification role;
- advances missed deadlines safely after a restart.

Marvin is also a restart-safe middle manager: administrators can schedule exact-Markdown announcements and native Discord polls in any permitted text or announcement channel, manage the queue, and add custom `/pet` responses without editing code.

Marvin also operates the private Dystopian Event Passport office. Administrators register an event role with its stamp artwork once; receiving that role permanently adds the stamp to the member's ledger. Members can privately render their current passport or any completed volume using their current server avatar and display name. Milestones are delivered by DM, with undeliverable notices held for the member's next `/passport` request.

The weekly rhythm is intentionally simple: nominations open six days before the watch party, voting opens three days before it, and voting closes one day before it.

Running setup opens the current pending cycle immediately, so a newly installed or reconfigured bot can be used at once. Later cycles follow the normal six-day schedule. While a future cycle is pending, `/movie status` shows the exact nomination-opening time.

## Run it

Requirements: Node.js 22.5 or newer (the bot uses Node's built-in SQLite module).

1. Create an application and bot in the [Discord Developer Portal](https://discord.com/developers/applications).
2. On its installation page, grant the bot these permissions: View Channels, Send Messages, Send Polls, Read Message History, Create Events, Manage Roles, and Manage Messages. In the Developer Portal's **Bot** page, enable the **Server Members Intent** so Marvin can notice event roles being added, then set `PASSPORT_ROLE_TRACKING=true` in Coolify. The explicit switch prevents a deployment from crashing if the privileged intent has not been enabled yet. Move the bot's role above the Movie Night notification role, and mark that notification role as mentionable so the bot can ping it without the broad Mention Everyone permission.
3. Copy `.env.example` to `.env` and fill in the token, application/client ID, and development server ID.
4. Install and register commands:

   ```powershell
   pnpm install
   pnpm register
   pnpm start
   ```

5. In Discord, run `/marvin` → Movie night → Movie settings. Choose the channel, IANA timezone, weekly day and local time, watch location, and optional notification role.

When a notification role is selected, setup creates a pinned welcome post explaining the weekly flow, with explicit **Join Movie Night** and **Leave Movie Night** buttons. The bot only manages the configured role and refuses to operate if that role is above its own role.

For development, `DISCORD_GUILD_ID` registers commands immediately in that server. Remove it before `pnpm register` if you want global commands; global propagation can take longer.

## Commands

- `/pet` — give Marvin a head pat and receive a completely professional response.
- `/treat` — compensate Marvin for his expanding portfolio of responsibilities.
- `/passport volume?` — privately render your current passport or a completed volume. It never accepts another member.
- `/marvin` → Passport office → Register event — register or update an event role and its stamp artwork; existing role holders are backfilled by default.
- `/marvin` → Passport office → Events — list active and retired event stamps.
- `/marvin` → Passport office → Retire event — stop new awards without deleting anyone's permanent stamp.
- `/marvin` → Passport office → Grant stamp — manually award a registered stamp for testing or corrections.
- `/movie suggest title` — nominate a movie during the nomination window. Members may suggest multiple distinct movies until the 25-title ballot is full.
- `/movie status` — privately show the phase, date, and nominations.
- `/marvin` → Movie night → Movie settings — configure or update the automatic schedule.
- `/marvin` → Movie night → Pause and `/marvin` → Movie night → Resume — emergency controls.
- `/marvin` → Scheduling → Timezone — set the local timezone used by friendly dates such as `Nov 6 2026 9am`.
- `/marvin` → Scheduling → Announcement — open a multiline editor and schedule the exact Markdown body.
- `/marvin` → Scheduling → Poll — schedule a native poll with 2–10 answers.
- `/marvin` → Scheduling → Forum post — schedule a forum post with a title, exact Markdown, existing tags, and persistent attachments.
- `/marvin` → Scheduling → Upcoming, `/marvin` → Scheduling → Inspect job, and `/marvin` → Scheduling → Cancel job — list, privately preview, or cancel pending work.
- `/marvin` → Scheduling → Teach Marvin, `/marvin` → Scheduling → Responses, and `/marvin` → Scheduling → Remove response — manage custom `/pet` and `/treat` responses.

For decorated polls, enter one answer per line. Put an emoji before a pipe when desired:

```text
🍄 | Mushrooms
🌲 | The forest
<:marvin:123456789> | Marvin decides
```

Announcements are stored and posted character-for-character, including line breaks and Discord Markdown. Announcements, polls, and forum posts support up to five optional role selectors (`role`, `role-2` through `role-5`). Selected roles are deduplicated and mentioned on the first line; only explicitly selected roles can be pinged. Discord's 2,000-character message limit still applies.

Announcements, polls, and forum posts can optionally repeat daily, weekly, monthly, or annually. Recurrence follows the configured managerial timezone and preserves the intended local clock time. Monthly and annual schedules use the last valid day when their anchor date does not exist (for example, January 31 becomes February 28 or 29, then returns to March 31). `/marvin` → Scheduling → Upcoming and `/marvin` → Scheduling → Inspect job identify recurring work; `/marvin` → Scheduling → Cancel job ends the entire series. After downtime, Marvin posts a due recurring job once and advances it to the next future occurrence rather than flooding every missed interval.

Forum scheduling opens a modal for the post title, comma-separated existing tag names, and exact opening-post Markdown. Selected attachments are copied immediately into `manager-attachments` beside the SQLite database and survive redeployments through the same persistent volume. One-off attachments are deleted after a successful post; recurring attachments remain until the series is cancelled. The first image becomes Discord's forum/gallery cover. Each scheduled attachment is limited to 20 MB.

Administrative commands require Discord's **Manage Server** permission. The same authorization is checked again when the command is handled.

## Storage and operations

State lives in `data/movie-night.sqlite` by default. Passport stamp artwork is preserved in `data/passport-stamps` by default. Mount/back up the entire `data` directory in Coolify so the ledger and original event art survive redeployments. The scheduler checks once per minute and serially catches up missed phase transitions after downtime. Tokens belong only in `.env`; never commit that file.

Run `pnpm test` for schedule tests and `pnpm run check` for syntax validation.

## Listener applications

Enable Server Members Intent and either LISTENER_ROLE_TRACKING=true or existing PASSPORT_ROLE_TRACKING=true. Configure Staff alerts first, then use /marvin → Safe Space → Listener applications. Set Enabled to Yes. Use a separate non-privileged Applicant role and give it read access to the fallback channel only. Never make Listener or moderator roles self-assignable. Marvin needs Manage Roles above Applicant, Listener and Safe Space, plus Send Messages and Pin Messages at the fallback.

Applicants can use the pinned My application button if DMs are closed or their role predates setup. Moderators can review and ask follow-ups; only administrators can approve or decline. Manual Listener grants bypass the application and leave availability unchanged. Approval grants Safe Space and Listener with availability off. Removing Applicant cancels a pending application. Saved answers are in the SQLite database: restrict access to it and its backups. Closed forms are deleted; hourly cleanup removes forms inactive for 30 days. Discord messages and backup copies are separate.

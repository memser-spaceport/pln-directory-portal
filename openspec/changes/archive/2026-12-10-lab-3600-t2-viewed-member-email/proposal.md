## Why

LAB-3600 (parent LAB-3561) is the next activation email after F4: T2 "Viewed a member". A member who opened someone from a team page about a month ago and did nothing more gets one email with one action: book that member's Office Hours, or open the profile again.

Decisions (the ticket's "Our assumptions (Dec 10)"):

- Profile views have no source, so "from a team page" is inferred: the same UTC day has a view of a team's page and a view of the profile of a current member of that team.
- "Did nothing for 30 days" is about that member only: no later view, Office Hours request or intro request (review decision, Dec 10: the ticket named only the first two). A visit to LabOS does not count.
- The weekly run takes views from 30 to 36 UTC dates ago. Once per viewer and viewed member, ever.
- Viewer: signed in, approved, not deleted, not on a team with the viewed member. The viewed member is never told.
- Kind `viewed-member`, the shared 7-day gap, Saturday 09:00 UTC, off by default.

Assumptions made while building:

- Office Hours requests are in two tables: `TimeRequest` ("Request time", for a member with no link) and `MemberInteraction` (`SCHEDULE_MEETING`, and `BROKEN_OH_BOOKING_ATTEMPT` when the link is broken). All three count. One on the day of the view counts too.
- One T2 per viewer and run, about the member they viewed last: the 7-day gap allows only one anyway.
- "Book office hours" also needs the viewer's `oh.demand.read` permission: without it the profile shows no "Schedule Meeting", so the email offers the profile instead.
- An `L0` team (hidden from the public) is not named in an email, as in F3.
- A viewed member who is deleted, rejected or not shown in the directory is not named in an email.
- Figma (13362:2139) draws only the Office Hours version. The other version is the same text without the Office Hours parts; its preview text "You opened {first name}'s profile last month." is new (pending Polina).
- No frontend link opens the booking itself, so both buttons open the profile.

## What Changes

- New module `apps/web-api/src/viewed-member-email/`: the view query, the template, the run, the weekly cron and a service route for QA.
- `ActivationEmailService`: the kind `viewed-member`, the optional input `aboutMemberUid` and its once-ever rule. No change to the shared rules.
- `ActivationEmailSend.aboutMemberUid`: without it the send row cannot say which member a T2 was about, and `teamUid` cannot stand in (F1 reads it as a team).
- `libs/contracts/src/schema/viewed-member-email.ts`: a leaf zod schema for the service route.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirement "T2 Viewed a member"; the gap, the profile-update pause, the LabOS copy and the tracking requirements name T2.

## Impact

- One additive migration: a nullable column on `ActivationEmailSend`, null for every existing row.
- New optional env vars: `ACTIVATION_T2_ENABLED` (off unless `true`), `ACTIVATION_T2_CRON`, `ACTIVATION_T2_MEMBER_UIDS`. `ACTIVATION_EMAIL_DRY_RUN` stays on; nothing is sent in this Goal.

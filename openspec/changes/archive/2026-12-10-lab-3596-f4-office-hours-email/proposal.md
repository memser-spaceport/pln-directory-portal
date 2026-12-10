## Why

LAB-3596 (parent LAB-3561) is the next activation email after F1, J3 and M1: F4 "Set up Office Hours". A team lead whose profile gets views, but who has no Office Hours link, gets one email with one action: set up Office Hours, so the members who looked can book a slot.

Decisions (Dec 10, 2026, by the person who owns the ticket):

- Audience: a current team lead on any team (the F1 rule) with empty `officeHours`, whose profile 2 or more different signed-in members viewed in the last 30 UTC days, read the way M1 reads views. Visitors who were not signed in never count.
- Kind `office-hours`. The shared 7-day gap applies, and the same member gets F4 again only after 30 UTC dates (`F4_REPEAT_DAYS`).
- The cron runs on Thursday at 09:00 UTC, after F1, J3 and M1.
- The copy and layout are the Figma frames F4 / Desktop (13460:2699) and F4 / Mobile (13460:2728), word for word, without the "Pick a slot length" step: LabOS has no slot-length setting (dropped pending Polina). For the same reason the subject is "Let members book time with you", not "30 minutes" (changed pending Polina).
- A lead who cannot set up Office Hours gets no F4: the profile shows that section only to an owner with `oh.supply.write` and to directory admins.
- No 90-day pause after a profile update (`profilePrompt: false`), as F1 since LAB-3534: a lead who edited their bio still has no Office Hours.
- Not copied to `LABOS_EMAIL`.

Assumptions made while building:

- A member who came back to LabOS still gets F4, like M1.
- No frontend link opens the Office Hours form directly, and frontend changes are out of scope. The button opens the member's own profile, which has the Office Hours section with "Add Office Hours". The time-request email's "Set up office hours" link does the same.

## What Changes

- New module `apps/web-api/src/office-hours-email/`: the template, the run, the weekly cron and a service route for QA.
- `ActivationEmailService`: the kind `office-hours` and its 30-date repeat window. No change to the shared rules.
- `libs/contracts/src/schema/office-hours-email.ts`: a leaf zod schema for the service route.
- The F1 team-lead condition moves to `apps/web-api/src/team-viewers/team-lead-where.ts`, used by F1 and F4. `MemberViewersModule` exports `MemberViewersService`. No behaviour change for F1 or M1.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirement "F4 Set up Office Hours"; the gap, the profile-update pause (F4 is not a profile prompt), the LabOS copy and the tracking requirements name F4.

## Impact

- No schema change and no migration.
- New optional env vars: `ACTIVATION_F4_ENABLED` (off unless `true`), `ACTIVATION_F4_CRON`, `ACTIVATION_F4_MEMBER_UIDS`. `ACTIVATION_EMAIL_DRY_RUN` stays on; nothing is sent in this Goal.

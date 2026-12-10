## Why

LAB-3598 (parent LAB-3561) is the next activation email: F2 "Add a deal". The Deals page is open to network teams, and most teams with a product have no deal there. The leads of such a team get one email with one action: submit a deal.

Decisions (Dec 10, 2026, "Our assumptions" in the ticket):

- Audience: the current leads (the F1 rule) of a network team that has a product and no deal. A network team is live (not `INACTIVE`) and not `L0`. A team has a product when it maintains a project that is not deleted.
- No deal means no `Deal` with the team as vendor in any status but archived, and no submission from the team that waits for review.
- One-off: a service route, no cron. Each lead gets F2 about a team once, ever. The shared 7-day gap applies.
- Off by default (`ACTIVATION_F2_ENABLED`), and dry run only in this Goal.

Assumptions made while building:

- `DealStatus` has no archived or deleted value. `DRAFT` and `ACTIVE` count as listed; `DEACTIVATED` counts as archived.
- A submission counts for the team it names as author or as vendor, while its status is `OPEN`.
- Decided in review: a deal or an open submission linked to no vendor team counts for the team with the same name (the public form and the back office often store only the name), and an approved submission counts as a listed deal for the team that sent it.
- A lead of several such teams gets one F2 per run, about the first team by name. A later run, after the 7-day gap, reaches the next team.
- F2 is not a profile prompt (no 90-day pause), goes to leads who use LabOS, and is not copied to `LABOS_EMAIL`, as F4.
- The copy and layout are the Figma frame F2 / Desktop, without the "Network deal" label on the example card: a card on the Deals page has no such label (dropped pending Polina).
- No frontend link opens the deal form directly, and frontend changes are out of scope. Both links open `/deals`, where a member with or without Deals access can open the form.

## What Changes

- New module `apps/web-api/src/add-deal-email/`: the template, the run and the service route `POST v1/service/activation-emails/add-deal/run`.
- `ActivationEmailService`: the kind `add-deal` and its once-ever rule per member and team, and `skipReason`, a read-only answer to whether a send would be skipped. No change to the shared rules.
- `libs/contracts/src/schema/add-deal-email.ts`: a leaf zod schema for the route.
- `TeamViewersModule` exports `TeamViewersEmailRunner`, and its `leads` is public, so F2 uses the F1 lead rule. No behaviour change for F1.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirement "F2 Add a deal"; the gap and repeat window, the profile-update pause, the LabOS copy and the tracking requirements name F2.

## Impact

- No schema change and no migration.
- New optional env var: `ACTIVATION_F2_ENABLED` (off unless `true`). `ACTIVATION_EMAIL_DRY_RUN` stays on; nothing is sent in this Goal.

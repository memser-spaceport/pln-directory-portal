## Why

LAB-3505 is the Job Aspirant activation email of LAB-3399: J3 "New roles for you". A Job Aspirant who showed interest in roles and stopped coming back gets one email with the new roles like those, posted since their last visit. LAB-3506 built the shared send rules (`ActivationEmailService.send`, kind `new-roles` already listed); F1 (LAB-3504) is the model for the template, the run, the cron and the service route.

Decisions (Dec 3, 2026, user via the LAB-3505 brief):

- Signals are what the backend stores: the member's `SavedJobOpening`, `JobOpeningInterest` and `JobApplication` rows of the last 90 days. Job views and half-finished applications are not stored and are a follow-up ticket.
- "See all new roles" opens the Job Board filtered by the role categories of the matched roles, newest first. No frontend change.
- "Keep your profile up to date" stays a quiet secondary link under the button and opens `/settings/profile`.
- Send delay 30 days without a visit, no cohort cap: code constants until LAB-3489 gives values.
- Opens are not tracked; clicks are page views with `utm_campaign=j3`.

## What Changes

- New module `apps/web-api/src/new-roles-email/`: the J3 matching (pure), the email template, the run (selection and send through `ActivationEmailService.send`), a weekly cron and a service route that can return the rendered email without sending (QA).
- `libs/contracts/src/schema/new-roles-email.ts`: a leaf zod schema for the service route.
- `activation-email.service.ts`: the preview stop link of a rendered QA email (`activationPreviewStopUrl`) moves there from the F1 runner, which now uses it. No behaviour change.

## Capabilities

### Modified Capabilities

- `activation-emails`: new requirement "J3 New roles for you"; a sent J3 is tracked with `roleCount` and `shownCount`.

## Impact

- No schema change and no migration. Reads `Member`, `MemberActivity`, `MemberApproval`, `PolicyAssignment`, `Policy`, `JobAlert`, `SavedJobOpening`, `JobOpeningInterest`, `JobApplication`, `TeamMemberRole` and `JobOpening` with existing indexes.
- New env vars, both optional: `ACTIVATION_J3_ENABLED` (off unless `true`) and `ACTIVATION_J3_CRON` (default Tuesday 09:00 UTC). A real send still needs `ACTIVATION_EMAIL_DRY_RUN=false`, `IS_EMAIL_ENABLED=true` and `ACTIVATION_EMAIL_TOKEN_SECRET`.
- Frontend: none. The links go to existing pages: `/jobs/openings/<uid>`, `/jobs?roleCategory=...&sort=newest`, `/settings/profile`.

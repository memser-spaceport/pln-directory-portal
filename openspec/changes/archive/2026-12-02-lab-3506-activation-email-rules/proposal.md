## Why

LAB-3399 sends one-action "activation" emails to members who stopped coming back: F1 "Who viewed your team" for team leads (LAB-3504) and J3 "New roles for you" for Job Aspirants (LAB-3505). Every activation email shares the same send rules and the same "Stop these emails" footer (LAB-3506, decided Dec 2). This change builds that shared part once, so each email only adds its own trigger and content. Nothing is sent by this change: no email uses it yet.

Decisions (Dec 2, 2026):
- "Came back to LabOS" is a new `MemberActivity.lastSeenAt`, set when a signed-in member uses the site (at most once an hour). Not PostHog.
- "Profile update" is a new `MemberActivity.profileUpdatedAt` / `TeamActivity.profileUpdatedAt`, set only by the edit routes a member uses. Not `updatedAt`, which background jobs also change.
- The timestamps live in their own tables, not on Member and Team (decided Dec 2, after review): member and team reads use Prisma `include`, which returns every Member/Team column, so a column there would reach public API responses.
- "Stop these emails" stops on page load (the page's script calls the API), plus `List-Unsubscribe` and `List-Unsubscribe-Post` headers. No confirm step.

## What Changes

- Schema: new tables `MemberActivity` (`memberUid` key, `lastSeenAt`, `profileUpdatedAt`) and `TeamActivity` (`teamUid` key, `profileUpdatedAt`), both deleted with their member or team; `NotificationSetting.activationEmailsEnabled` (default on); and a new `ActivationEmailSend` log (one row per activation email sent).
- A global interceptor sets `lastSeenAt` for the signed-in member of a request, throttled to once an hour per member.
- The member and team edit routes set `profileUpdatedAt`.
- `ActivationEmailService.send()`: the one way to send an activation email. It applies the send rules (opted out, 90-day cap, 90-day pause after a profile update, came back), claims the 90-day slot, sends through SES with the shared footer and the List-Unsubscribe headers, and frees the slot if SES fails.
- A signed stop link (`ACTIVATION_EMAIL_TOKEN_SECRET`) and public routes to stop and turn the emails back on. Signed-in GET/PUT of the preference for `/settings/email`.
- `AwsService.sendHtmlEmail` takes optional extra headers. `emailShell` takes the activation footer.

## Capabilities

### New Capabilities

- `activation-emails`: shared send rules, stop link and preference for activation emails.

## Impact

- `apps/web-api/prisma/schema.prisma` + one migration (additive: a default-true boolean and three new tables).
- New module `apps/web-api/src/activation-emails/`.
- `app.module.ts` (the interceptor), the member and team edit controllers, `notification-settings.controller.ts`, `utils/aws/aws.service.ts`, `job-match/emails/email-layout.ts`.
- `libs/contracts`: request/response schemas for the new routes.
- New env var `ACTIVATION_EMAIL_TOKEN_SECRET` (dev and prod SSM), needed before F1 or J3 sends anything. No activation email goes out without it.

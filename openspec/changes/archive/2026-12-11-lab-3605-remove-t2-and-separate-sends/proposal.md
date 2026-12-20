## Why

On Dec 10 and 11, 2026 the team decided that team leads get one "update your team" email instead of F1, F2, F3 and F4 as separate emails, and that T2 "Viewed a member" is dropped for now (LAB-3561). `lab-3561` still has the four separate builds (LAB-3596, LAB-3598, LAB-3599, LAB-3600). None of them was ever sent. This change (LAB-3605) removes what will not ship. The combined email is a sibling ticket (LAB-3606) and uses the F2, F3 and F4 rules as items of its list.

## What Changes

- T2 is removed completely: module, service route, cron, flags, template, send rule and tests.
- F2, F3 and F4 are no longer emails. Their service routes, crons, flags, templates, send kinds and repeat windows are removed.
- The F2, F3 and F4 rules stay with the same checks: who qualifies, the reason when a team or member does not, the F3 city and focus area matching, and the F4 access and viewer checks. They only read.
- The team lead is no longer part of the F2 and F3 rules: the email that uses them picks the leads with the F1 lead rule.
- The migration `20261210150000_activation_email_about_member` stays. It adds the nullable column `ActivationEmailSend.aboutMemberUid`, which nothing writes or reads now.

F1, M1, J3 and the shared send rules do not change.

## Capabilities

### Modified Capabilities

- `activation-emails`: the F2, F3, F4 and T2 email requirements are removed. New requirements hold the F2, F3 and F4 rules. The LabOS copy, the profile-update pause, the tracking and the repeat window requirements no longer name the removed emails.

## Impact

- Removed routes (service auth, never called in production): `POST v1/service/activation-emails/{add-deal,team-events,office-hours,viewed-member}/run`.
- Removed env vars: `ACTIVATION_F2_ENABLED`, `ACTIVATION_F3_*`, `ACTIVATION_F4_*`, `ACTIVATION_T2_*`.
- No new migration. An environment that ran `lab-3561` can hold `ActivationEmailSend` rows of the removed kinds; they still count for the 7-day gap and for nothing else.

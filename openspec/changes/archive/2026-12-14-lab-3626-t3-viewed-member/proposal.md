## Why

T3 "Viewed a member" is one of the two fallback activation emails of LAB-3624: a signed-in member who opened another member from a team page and did nothing for a month gets one reminder. The email was built as T2 in LAB-3600 and removed in LAB-3605 before it was ever sent. This change (LAB-3626) brings it back under the name T3, because T2 is now "Viewed a team" (LAB-3625), and moves its run to Friday.

## What Changes

- The `viewed-member-email` module, its service route, cron, template and tests come back, with every T2 name changed to T3 (`ACTIVATION_T3_ENABLED`, `ACTIVATION_T3_CRON`, `ACTIVATION_T3_MEMBER_UIDS`, `utm_campaign=t3`).
- The default cron is Friday 09:00 UTC, the last activation email of the week (was Saturday).
- The send kind `viewed-member` and its rule come back in `ActivationEmailService`: once per viewer and viewed member, ever, recorded in `ActivationEmailSend.aboutMemberUid`.
- Who gets it, the copy and the one button are the same as in LAB-3600 with its review fixes (intro requests count, `L0` teams are not named).

## Capabilities

### Modified Capabilities

- `activation-emails`: adds the T3 requirement; the 7-day gap, the LabOS copy and the tracking requirements name T3.

## Impact

- Route (service auth): `POST v1/service/activation-emails/viewed-member/run`.
- Env vars: `ACTIVATION_T3_ENABLED` (off unless `true`), `ACTIVATION_T3_CRON`, `ACTIVATION_T3_MEMBER_UIDS`. Dry run unless `ACTIVATION_EMAIL_DRY_RUN=false`.
- No new migration: `20261210150000_activation_email_about_member` (the nullable `ActivationEmailSend.aboutMemberUid`) is already on the branch.

## Why

After the reviews of T2 "Viewed a team" (LAB-3625) and T3 "Viewed a member" (LAB-3626), the user decided two things (LAB-3624). First, the 7-day gap alone lets a member who browses every week get T2 or T3 every Thursday or Friday. That gap then blocks F1, "Update your team", J3 and M1 for that member every week. Second, a service route call with no body must not run the whole cron selection by accident.

## What Changes

- T2 and T3 together go to a member at most once in 30 UTC dates (`TEAM_MEMBER_FALLBACK_REPEAT_DAYS`), counted like M1 and J3. The per-target rules stay: T2 once per team, T3 once per viewed member, ever. The 7-day gap stays as well.
- `memberUids` (1 to 20) is required by `POST v1/service/activation-emails/viewed-team/run` and `.../viewed-member/run`. No body, `{}` or `{ "renderOnly": true }` is a 400. The crons do not change.
- The spec's LabOS copy rule names T2. The F2/F3/F4 scenario no longer says that no cron is for T2, because T2 is now "Viewed a team" and has a cron.

## Capabilities

### Modified Capabilities

- `activation-emails`: the repeat window requirement, the T2 and T3 run routes, the LabOS copy and the F2/F3/F4 scenario.

## Impact

- Service routes: a call without `memberUids` now gets a 400 where it used to run everyone.
- No migration or env change.

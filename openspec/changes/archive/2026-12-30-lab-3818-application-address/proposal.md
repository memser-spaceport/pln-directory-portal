# Application addresses for signed-in people (LAB-3818)

## Why

`jobReferEmail` and `jobReferCcEmails` say where a team's applications go. They follow the rule of the members' contacts: only signed-in people get them.

## What Changes

- One response step for all routes leaves the two fields out when nobody is signed in. The routes behind the internal token keep them.
- The job board gives `jobReferEmail: null` then. `inAppApplyAvailable` stays the same.
- Lists cannot be filtered, ordered or made distinct by the two fields.

## Impact

- Specs: `team-roles` (TR-5).
- The frontend sends `jobReferEmail` in a team save only when it was changed. Release that first.
- No migration.

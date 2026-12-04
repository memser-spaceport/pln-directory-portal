## Why

LAB-3535 (Goal LAB-3399): J3 "New roles for you" (LAB-3505) sends new roles like the ones a Job Aspirant saved, marked interest in or applied to, from any location. When the member's recent roles show one clear location, J3 should keep to it, and still keep remote roles.

Decisions (Dec 4, 2026, user via the LAB-3535 brief):

- Role views are not stored on the backend (`JobCandidateView` is employers viewing candidates; role page views are PostHog events only). The location signal is the one J3 already uses: saved roles, marked interest and applications of the last 90 days. No new events.
- Recipient, activity, match and 30-day return rules and the live-job-alert exclusion stay as they are.
- The filter applies when at least 2 distinct signal roles with a place share one; a remote role and a role with no location stay.
- The service route's `renderOnly` report carries the filter per member for the metrics.

## What Changes

- `new-roles-email.logic.ts`: location normalization, remote entries, the member's shared places, the filter on the ranked matches and the board `location` values.
- `new-roles-email.constants.ts`: `J3_REMOTE_LOCATION_WORDS`, `J3_MIN_LOCATED_SIGNAL_ROLES`.
- `NewRolesEmailRunner`: reads the signal roles' `location`, applies the filter, reports `locationFilter` in `renderOnly`, tracks `locationFilterApplied`.
- `new-roles-email.ts`: "See all new roles" adds `location=<A>|<B>` when the filter is on (the Job Board reads `location` and filters on exact stored values).
- `libs/contracts/src/schema/new-roles-email.ts`: optional `locationFilter` per member.

## Capabilities

### Modified Capabilities

- `activation-emails`: "J3 New roles for you" gets the location filter; a sent J3 is also tracked with `locationFilterApplied`.

## Impact

- No schema change, no migration, no new env var. One more column (`JobOpening.location`) in the signal role select.
- Frontend: none. The board already reads `location`.

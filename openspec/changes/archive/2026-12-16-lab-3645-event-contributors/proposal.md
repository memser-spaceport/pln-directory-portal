## Why

The new Event contributors page (LAB-3627, People and Teams tabs) and its two tiles on All Events need every person and team that hosted, spoke at or sponsored an event in the last 12 months, with what the cards and the filter rail show. The page filters on the client, so one response holds the full lists.

## What Changes

- New public `GET /v1/irl/contributors` (LAB-3645) with `{ windowStart, people, teams }`.
- A contributor has a host, speaker or sponsor mark on a guest row of an approved, not deleted event that starts on or after now minus 12 months, or on a gathering-level guest row (`eventUid` null) of a gathering that has such an event.
- Counts are distinct events per role and in total; a gathering-level row never counts a contribution twice.
- Focus areas come from the events' tags (`FA1`..`FA4`); regions from the events' countries (venue address, gathering country, gathering name) mapped to five regions.
- `GET /v1/irl/events/contributors` and `GET /v1/irl/guests` do not change.

## Capabilities

### New Capabilities

- `irl-event-contributors`: the contributors list of the Event contributors page.

## Impact

- `libs/contracts`: `pl-event-contributors.ts` schema, `getPLEventContributorsList` route.
- `apps/web-api/src/pl-events`: `pl-event-contributors.ts`, `pl-event-contributors.service.ts`, `pl-event-contributors.controller.ts`, `pl-event-regions.ts`, the module, their specs; the in-memory Prisma fixture gets the relations the service reads.
- No schema change, no migration, no new dependency (`i18n-iso-countries` is already a production dependency).

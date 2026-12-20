## Why

LabOS Events gets Calendars (Goal LAB-3663): a member saves a named set of All Events filters as a custom calendar, shares it with members or by link, and follows focus areas, cities and other members' shared calendars. The frontend needs the calendars and follows stored per member and guarded by visibility on the server.

## What Changes

- New `PLEventCalendar` table: owner, name, description, filters (`focus`, `city`, `host`, `topic` text lists) and visibility `PRIVATE` (default), `MEMBERS` or `LINK`.
- `FollowEntityType` gets `FOCUS_AREA`, `CITY` and `EVENT_CALENDAR`; the follows live in the existing `Follow` table.
- New routes under `/v1/irl`: `GET /calendars/mine`, `POST /calendars`, `GET|PATCH|DELETE /calendars/:uid`, `POST|DELETE /calendar-follows`.
- The backend stores and guards filters only. Upcoming counts and next event dates are worked out in the browser with the All Events filter, so they match All Events exactly (decided on LAB-3663 by t1).
- Team follow reads do not change; they keep reading `TEAM` rows only.

## Capabilities

### New Capabilities

- `event-calendars`: custom event calendars, their visibility, and the follows of focus areas, cities and shared calendars.

## Impact

- `apps/web-api/prisma`: schema and migration `20261217120000_pl_event_calendars` (additive: a new enum, three enum values, a new table).
- `libs/contracts`: `schema/pl-event-calendar.ts`, `lib/contract-pl-event-calendars.ts`.
- `apps/web-api/src/pl-events`: `pl-event-calendars.service.ts`, `pl-event-calendars.controller.ts`, the module, the in-memory Prisma fixture (`pLEventCalendar`, `follow`, `upsert`, compound keys) and specs.
- `apps/web-api/src/follows`, `team-news`: specs only, pinning that team reads ignore the new follow kinds.
- `docs/FOLLOW.md`, `AGENTS.md` directory map.

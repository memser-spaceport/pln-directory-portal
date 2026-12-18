## 1. Contract and data

- [x] 1.1 `pl-event-calendar.ts` schemas (bodies, follow target, responses, limits) and `contract-pl-event-calendars.ts` routes
- [x] 1.2 `PLEventCalendar` model, `PLEventCalendarVisibility` enum, three `FollowEntityType` values, additive migration

## 2. Backend

- [x] 2.1 `PLEventCalendarsService`: mine, create (cap under a member-row lock), read by visibility, edit, delete with its follows in one transaction, follow and unfollow
- [x] 2.2 `PLEventCalendarsController`: guards, bodies and queries parsed in the controller, registered in `PLEventsModule`
- [x] 2.3 Owner shown only when the directory shows them

## 3. Tests

- [x] 3.1 Visibility matrix, validation and limits, edit, delete, follows, mine lists, owner visibility
- [x] 3.2 Team follow reads ignore the new follow kinds (follows service, TEAM_NEWS push copy, digest page)
- [x] 3.3 Mutation check of every rule

## 4. Docs

- [x] 4.1 `docs/FOLLOW.md`, `AGENTS.md` directory map

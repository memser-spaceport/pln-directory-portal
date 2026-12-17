## 1. Contract

- [x] 1.1 `PLEventHostSuggestionSchema` and `ResponsePLEventHostSuggestionsSchema` in `pl-event-body.ts`; the `GET /v1/irl/events/hosts` route (`searchPLEventHosts`) in `contract-pl-events.ts`

## 2. Backend

- [x] 2.1 Export the member and team filters of `pl-event-host-match.ts` (`visibleMemberWhere`, `VISIBLE_TEAM_WHERE`)
- [x] 2.2 `suggestHosts` and `PLEventHostSuggestionsService` (`pl-event-host-suggestions.service.ts`): a "contains" name query per kind, plus "starts with" and "word starts with" only when it fills its 12 rows, the main team read for the returned members only, the `HostMatcher` check, ranking, at most 8
- [x] 2.3 `searchHosts` in `PLEventFormHelpersController` (flag, query checks) and the provider in `PLEventsModule`
- [x] 2.4 `docs/EVENTS.md` form lookups table and the `pl-events` line in `AGENTS.md`

## 3. Tests

- [x] 3.1 Service on the in-memory Prisma fixture: order, case, at most 8, crowding by earlier names, who can be suggested, `%` `_` `\`, the `HostMatcher` check (duplicates, member and team, deleted duplicate team, stray spaces), room after drops, fields
- [x] 3.2 Controller: trim, 400s, under 2 characters, 100 characters, flag off, no cache
- [x] 3.3 Route through Nest's router: `/v1/irl/events/hosts` is not taken by `/:uid`
- [x] 3.4 Mutation check of the population filter, the escape, the ranking, the `HostMatcher` check and the query limits

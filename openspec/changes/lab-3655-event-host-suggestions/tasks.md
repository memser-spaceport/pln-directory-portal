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

## 4. Saved host links (scope change, 2026-12-17)

- [x] 4.1 Contract: `hostLink` and `coHosts[].link` on the write body; `link` on the read's hosts and co-hosts; editor `hostLink` and `coHosts[].link`
- [x] 4.2 Store the links in `privateDetails` (`hostLink` with its name, `link` per co-host row); keep, drop or clear them on save (`keptHostLink`, `HostMatcher.visibleLinkNames`)
- [x] 4.3 `HostMatcher.resolve` takes rows with saved links: one members and one teams query for links and names together; a hidden link matches nobody
- [x] 4.4 Detail, list and `syncHostLinks` read the saved links (`eventHostRefs`)
- [x] 4.5 Suggestions: drop the `HostMatcher` check, so namesakes are suggested; images come with the name queries
- [x] 4.6 Specs and a mutation check of the save, read and suggestion rules; `docs/EVENTS.md`

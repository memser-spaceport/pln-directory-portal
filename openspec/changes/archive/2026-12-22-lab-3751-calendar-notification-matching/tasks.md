## 1. Backend

- [x] 1.1 Contract and route `GET /v1/irl/calendar-notifications`, public, `Cache-Control: no-store`
- [x] 1.2 Env switches, off by default; email needs in-app
- [x] 1.3 `calendarFacets`, `matchesCalendar`, `followToFilters` in `libs/contracts`

## 2. Tests

- [x] 2.1 Route: off by default, `True` / `true` / `false` / unset, email needs in-app, not cached
- [x] 2.2 The matcher on the whole case table; the frontend matcher gives the same results
- [x] 2.3 Mutation check: a change to any facet rule fails a case

## 3. Docs

- [x] 3.1 `docs/EVENTS.md`, `.env.example`

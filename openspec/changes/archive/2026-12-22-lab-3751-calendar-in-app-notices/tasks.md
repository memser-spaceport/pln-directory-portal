## 1. Backend

- [x] 1.1 Migration: snapshot, changes, notice claims, scan state, `ownerNotified`
- [x] 1.2 Scan job, advisory lock, silent refill, off with the switch
- [x] 1.3 Recipients, claims, the cap of 5 and the summary
- [x] 1.4 Notice texts, without a calendar in them
- [x] 1.5 Follow and unfollow of an own calendar
- [x] 1.6 "Removed from Events" in place of "cancelled"; no notice for a removed copy

## 2. Tests

- [x] 2.1 Scenarios in memory and on a real Postgres
- [x] 2.2 Mutation check: recipients, privacy, dedupe and cap
- [x] 2.3 Removed events and their copies: name, start date in its own zone, visibility, late notices

## 3. Docs

- [x] 3.1 `docs/EVENTS.md`, `.env.example`, `AGENTS.md`

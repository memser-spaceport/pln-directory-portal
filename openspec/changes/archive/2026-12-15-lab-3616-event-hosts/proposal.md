# Proposal

## Why

An event host and its co-hosts are plain names typed on the submit form. "Protocol Labs" hosts dozens of events, but nobody can open the team from them (Goal LAB-3616, R6 to R14). A member named as host is not marked as going either, so the going list misses the people who run the event.

Separately, a named member who marks "not going" comes back after the next edit or approval: "not going" deletes the guest row and the next sync of named members writes it again (R14).

## What Changes

- **LAB-3637, host match on read.** The event list (`GET /v1/irl/events`) and the event detail (`GET /v1/irl/events/:uid`) add a `match` to each host and co-host: `{ kind: 'member' | 'team', uid, image }` when the name equals exactly one visible member or team after trimming and ignoring case, else `null`. Matching runs on every read, so old events, new events and events synced from the PL events app all get it. Existing `host` and `coHosts` fields keep their values; `match` is added beside them. One members query and one teams query per response.
- **LAB-3638, member hosts are going.** Each create and edit through the LabOS event write path (member form, MCP, partner key) links each host and co-host that matches exactly one member as `HOST` or `CO_HOST`. The existing approval sync then marks these members as going. A team host links nobody. The submitter is marked only when they are a host. Links sent in `associations` keep working and are combined with the derived ones. There is no backfill, and events synced from the events app are not touched.
- **R14 fix, "not going" stays.** When a member's row for an event is removed through the attendance routes, the system stores a "not going" record for that member and event. The sync of named members skips a member with that record. When the member says "going" again, the record is deleted. This fixes it for every named member (host, speaker, sponsor), not only hosts.
- One additive Prisma migration: a new table for "not going" records, and a boolean column on `PLEventAssociation` that marks links derived from host names.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `irl-event-details`: the event list and the event detail carry a host match for each host and co-host (new requirements; the existing ones stay as they are).
- `irl-event-attendance`: member hosts become going when an event is approved, and a "not going" survives later edits and approvals (new requirements; the existing ones stay as they are).

## Impact

- Code: `apps/web-api/src/pl-events` (list and detail read, `PLEventWriteService` create, update and sync of named guests, `PLEventGuestsService` going and not-going paths), a new host matcher in the same module, and `libs/contracts/src/schema/pl-event-list.ts`, `pl-event-attendance.ts` and `pl-event-details.ts` (response schemas only).
- API: additive response fields `host.match` and `coHosts[].match` on the list, and `details.host.match` and `details.coHosts[].match` on the detail. No request change and no new route.
- Database: one migration (`CREATE TABLE "PLEventGuestOptOut"`, `ALTER TABLE "PLEventAssociation" ADD COLUMN "fromHostName" BOOLEAN NOT NULL DEFAULT false`). It is safe for existing rows and runs automatically on deploy.
- Frontend: LAB-3639 reads `match` to show the photo or logo and the profile link. An older frontend ignores it.
- Docs: `docs/EVENTS.md` (list example and write notes) and `docs/DATABASE_SCHEMA.md` (new table and column).

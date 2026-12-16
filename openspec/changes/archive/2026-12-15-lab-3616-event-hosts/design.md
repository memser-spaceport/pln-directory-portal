# Design

## Context

See proposal.md for why. The current state:

- Host names are text. The host is the `PLEvent.hostName` column, with `additionalInfo.details.host` as a fallback for old rows. Co-hosts are `additionalInfo.details.coHosts[].name`. `assembleEventDetails` (`pl-event-details.mapper.ts`) joins the two for every read. The events sync and the LabOS write path both write these fields.
- The list (`PLEventsService.listPLEvents` → `toEventListItem`, `pl-event-list.ts`) returns `host: { name, logo }` and `coHosts: [{ name }]`. The detail (`getPLEventDetail` → `toPLEventDetail`, `pl-event-detail.ts`) returns `details.host` and `details.coHosts` as `{ name, logo }`, typed by `PLEventDetailsSchema`. That schema is also the stored shape of `additionalInfo.details`.
- `PLEventWriteService` is the one write path for LabOS events: member form, MCP and partner keys (`EventActor`). On create and on an edit that sends `associations`, `replaceAssociations` deletes every link of the event and writes the sent ones. `syncNamedGuests` then writes a guest row for each MEMBER link while the event is approved, not deleted and has a gathering, and removes those rows otherwise. Deleting a link cascades to the guest rows that point at it (`PLEventGuest.associationUid`, `onDelete: Cascade`).
- "Not going": the drawer calls `POST /v1/irl/locations/:uid/events/guests` (`deletePLEventGuests`). The old gathering form calls `PUT /v1/irl/locations/:uid/guests/:guestUid` (`modifyPLEventGuestByLocation`), which deletes every event row in the window and writes the selected ones again. Neither leaves a trace, so the next `syncNamedGuests` writes the row again (R14).
- Visibility helpers already exist. For members, `directoryVisibleMemberWhere()` plus `deletedAt: null`, as used by search and the LabOS agent member page. For teams, `PUBLICLY_VISIBLE_TEAM_WHERE` (not `L0`) and status not `INACTIVE` (`LIVE_TEAM_WHERE`), which is the crawl index rule.

## Goals / Non-Goals

**Goals:**

- One host matcher, used by the two reads and by the write path, so "matches one member" means the same everywhere.
- Two queries per response, whatever the page size.
- Additive response fields; no request change.
- A "not going" that survives every later sync of named members, for any named member.

**Non-Goals:**

- Sponsors, the `host` list filter, search, and the stored `additionalInfo` are unchanged.
- Other reads that show hosts (upcoming events, profile events, digest, MCP event tools) get no `match` in this change. The FE half (LAB-3639) uses the list and the drawer only.
- No backfill. The events-app sync (`pl-event-sync.service.ts`, `events/event-guests-sync.helper.ts`) and team attendance (`team-event-attendance.service.ts`) do not derive links and do not read "not going" records.
- No team links: a team host gets no `PLEventAssociation`.

## Decisions

### D1. Response contract

`match` is added beside the existing fields and is always present (`null` when there is no match):

```ts
// libs/contracts/src/schema/pl-event-details.ts (leaf module, zod only)
export const PLEventHostMatchSchema = z
  .object({
    kind: z.enum(['member', 'team']),
    uid: z.string(),
    image: z.string().nullable(), // member photo URL (Member.image.url) or team logo URL (Team.logo.url)
  })
  .nullable();
```

List item, `GET /v1/irl/events` (`ResponsePLEventListItemSchema`):

```json
{
  "uid": "cmevt123",
  "name": "Lisbon Builders Night",
  "host": {
    "name": "Protocol Labs",
    "logo": null,
    "match": { "kind": "team", "uid": "cmteam1", "image": "https://.../pl-logo.png" }
  },
  "coHosts": [
    { "name": "Jane Doe", "match": { "kind": "member", "uid": "cmmem7", "image": "https://.../jane.jpg" } },
    { "name": "PL", "match": null }
  ]
}
```

`host` stays `null` when the event has no host. `coHosts` items keep only `name` and add `match`.

Detail, `GET /v1/irl/events/:uid` (`ResponsePLEventDetailSchema.details`):

```json
{
  "details": {
    "tags": [],
    "host": {
      "name": "Protocol Labs",
      "logo": null,
      "match": { "kind": "team", "uid": "cmteam1", "image": "https://.../pl-logo.png" }
    },
    "coHosts": [{ "name": "Jane Doe", "logo": null, "match": { "kind": "member", "uid": "cmmem7", "image": null } }],
    "sponsors": [{ "name": "Filecoin Foundation", "logo": null }]
  }
}
```

The other `details` fields are unchanged. `sponsors` gets no `match`. The editor-only fields (`hostName`, `coHosts` with emails, `associations`) are unchanged.

Schema placement: `PLEventDetailsSchema` is also the stored shape, so `match` does not go in `PLEventDetailsPartySchema`. A response-only `PLEventReadDetailsSchema = PLEventDetailsSchema.extend({ host: <party + match>.nullable(), coHosts: z.array(<party + match>) })` is used by `ResponsePLEventDetailSchema.details`. The list item schema adds `match: PLEventHostMatchSchema` to its `host` and `coHosts` objects. The FE (LAB-3639) builds the link from `kind` and `uid` (`/members/<uid>`, `/teams/<uid>`). The backend returns no URL.

Alternative considered: a separate top-level `hostMatches` map keyed by name. Rejected because the FE would have to join by name, and two hosts with the same name are handled more simply inline.

### D2. One matcher

A new `apps/web-api/src/pl-events/pl-event-host-match.ts`:

- `hostKey(name)`: `name.trim().toLowerCase()`, or `null` for an empty name.
- `pickHostMatch(key, memberRows, teamRows)` (pure): collects the members and teams whose `hostKey(name)` equals `key`. Exactly one gives the match; zero or more than one gives `null`.
- `HostMatcher.resolve(db, names)` (one call per response): dedupes the keys, then runs one `member.findMany` and one `team.findMany` with `OR: keys.map(k => ({ name: { equals: <trimmed name>, mode: 'insensitive' } }))`. Both are `AND`ed with the visibility rule (D3) and select `uid`, `name`, and `image { url }` or `logo { url }`. It returns `Map<key, HostMatch | null>`. With no keys it makes no query. `db` is the Prisma client or a transaction client.

The result is decided in code by `pickHostMatch` on the trimmed, lowercased names, not by the SQL. The SQL filter only narrows the rows. So how Prisma 4.4 compiles `equals` + `insensitive` (exact compare or `ILIKE`, where `_` and `%` are wildcards) does not change the result. Extra rows are dropped in code. The same `OR` of `equals` + `insensitive` is already used by the list's `host` filter. A page has at most 100 events (`PL_EVENT_LIST_MAX_LIMIT`), so the `OR` stays at a few hundred terms at most.

Alternatives considered: `$queryRaw` with `lower(trim(name)) = ANY($1)`. It is exact on both sides but against rule 21 (prefer Prisma). Kept as the fallback if directory names with stray spaces turn up (see Risks). Also rejected: matching inside `assembleEventDetails`. It is pure and used by sync code that must not query.

### D3. Who can be matched

- Member: `deletedAt: null` and `directoryVisibleMemberWhere()` (approved, or `member.profile.visible` and not rejected). This is the rule global search and the LabOS agent member page use.
- Team: `status` not `INACTIVE` and `PUBLICLY_VISIBLE_TEAM_WHERE` (access level null or not `L0`). This is the crawl index rule: a team every viewer can open.
- Hidden members and teams do not match and do not count toward "two or more".
- The rule is the same for every viewer. An embed always reads as signed out, and the signed-in page shows the same event, so they get the same links. A signed-in member could open some `L0` teams, but showing them a link a visitor does not get would make one event read two ways for little gain.

Alternative considered: count hidden rows toward ambiguity. Rejected because a deleted duplicate team ("protocol labs", `INACTIVE`) would then unlink the live team forever.

### D4. Reads

- `listPLEvents`: after the events are loaded, it collects the host and co-host names of every item from `assembleEventDetails` and calls `HostMatcher.resolve` once. This runs in the same `Promise.all` as the guest queries. `toEventListItem` takes the map, as an added optional argument, and sets `match` with `?? null`.
- `getPLEventDetail`: the same, with one more entry in its `Promise.all`. `toPLEventDetail` gets `hostMatches` in `PLEventDetailParts` and adds `match` to `details.host` and `details.coHosts`.

### D5. Host links on write (LAB-3638)

A new column `PLEventAssociation.fromHostName Boolean @default(false)` marks a link the write path derived from a name. Sent links stay `false`.

Inside the create and update transactions, after the event row is saved:

1. Sent links: create and an edit with `associations` call `replaceAssociations` as today, but its `deleteMany` keeps the derived rows (`fromHostName: false` only).
2. Derived links, in a new private `syncHostLinks(saved, tx)` that runs on every create and every `updateEvent`:
   - It reads the names from the saved row: the host from `hostName`, the co-hosts from `additionalInfo.details.coHosts[].name`.
   - It resolves them with `HostMatcher.resolve(tx, names)` and keeps only `kind: 'member'` matches. A team match, or a tie between a member and a team, gives no link.
   - The wanted set is `(HOST, member)` for the host and `(CO_HOST, member)` for each co-host, without the pairs a sent link already has.
   - It deletes the derived rows not in the wanted set (by uid; the cascade removes their guest rows) and creates the missing ones (`entityType: MEMBER`, `fromHostName: true`). Rows that stay are left alone, so their guest rows keep `createdAt`, and with it the face order.
3. `syncNamedGuests(saved, tx)` as today, with the "not going" check from D7.

`decide` and `deleteEvent` do not change names, so they skip step 2 and run step 3 as today.

Why a column: an edit without `associations` must recompute the derived links but keep the sent ones, so the two must be told apart. Alternatives considered:

- (a) Derive only when the body sends no `associations`. An MCP create with a speaker and a member host would then never mark the host.
- (b) Guess "derived" from the old names. A sent `HOST` link that also matches the name would be dropped.
- (c) Keep the derived uids in `privateDetails` JSON. Hidden state in a JSON blob, and it races with other writers of that blob.

A migration is needed anyway for D7, so the boolean adds no deploy risk.

Scope of actors: every caller of `PLEventWriteService.createEvent` and `updateEvent`, meaning the member form, MCP and partner keys. These are all LabOS-stored events with one write path and one rule. The events-app sync never calls it. Partner-key events are included: decided 2026-12-15 (Oleg).

### D6. No backfill

Nothing runs over existing events. An event approved before the release gets host links on its first edit after the release. The events-app sync is untouched.

### D7. "Not going" record (R14)

New table, one additive migration:

```prisma
model PLEventGuestOptOut {
  id        Int      @id @default(autoincrement())
  uid       String   @unique @default(cuid())
  eventUid  String
  event     PLEvent  @relation(fields: [eventUid], references: [uid], onDelete: Cascade)
  memberUid String
  member    Member   @relation(fields: [memberUid], references: [uid], onDelete: Cascade)
  createdAt DateTime @default(now())

  @@unique([eventUid, memberUid])
  @@index([memberUid])
}
```

It adds back-relations `PLEvent.guestOptOuts` and `Member.eventGuestOptOuts`. A relation field is never returned by an `include` that does not name it, so no member or team response changes (unlike a scalar column).

Written in the same transaction as the delete, with `createMany({ skipDuplicates: true })`, for the member whose rows are removed, whoever acts:

- `deletePLEventGuests`: each `(memberUid, eventUid)` pair of an `events` entry. For a full-gathering delete (`events: []`), each event uid of that member's deleted event rows at the gathering. The method already reads these before the transaction; `memberUid` is added to that select.
- `modifyPLEventGuestByLocation`: the window events the member had a row for before, minus the newly selected ones.

Cleared with `deleteMany` for `(member, events)`:

- `createPLEventGuestByLocation` with `events` (`POST /v1/irl/locations/:uid/guests`).
- `modifyPLEventGuestByLocation` for the newly selected events.

Read by `syncNamedGuests`: one `findMany` of the event's records for the named members. A member with a record and no guest row is skipped. A member who has a row, added by another path after the record, keeps it and gets their flags as today.

Records are written for any event, named or not. A member later named as host after saying "not going" stays not going until they say "going". The cost is one small row per click.

A directory admin's removal also writes a record. Otherwise an admin removing a host from the going list is undone by the next edit, which is the same bug.

Alternatives considered:

- (a) A key in `PLEvent.privateDetails`, with no migration. A member's click would rewrite the event row and bump `updatedAt`. It would also race: `updateEvent` builds `privateDetails` from the event it loaded before its transaction, so a concurrent edit drops the record.
- (b) Keep the guest row with a "not going" flag. Every going read (count, faces, attendee list, profile events, upcoming, push candidates, digest) would need a new filter.
- (c) A flag on `PLEventAssociation`. Edits that send `associations` replace the links, and the bug also hits rows that have no link.

### D8. Migration

One folder, `apps/web-api/prisma/migrations/<timestamp>_pl_event_host_links/migration.sql`:

- `CREATE TABLE "PLEventGuestOptOut"` with its unique index, its `memberUid` index, and the two foreign keys `ON DELETE CASCADE`.
- `ALTER TABLE "PLEventAssociation" ADD COLUMN "fromHostName" BOOLEAN NOT NULL DEFAULT false`. PostgreSQL 11+ adds a column with a constant default without rewriting the table. Existing links read as sent links, which is what they are.

The SQL is generated with `prisma migrate diff` from the old to the new schema, not hand-written. It applies automatically on deploy. Rollback: the old code ignores both objects, so a code revert needs no down migration.

## Risks / Trade-offs

- [The DB side is not trimmed, so a directory name stored with stray spaces ("Protocol Labs ") is not found] → Accept for now. If QA finds such names, switch the two queries to `$queryRaw` with `lower(trim(name))` (D2 fallback). The result rule stays in `pickHostMatch`.
- [JS `toLowerCase` and the database's case folding differ for some characters (for example `ß`, Turkish `İ`)] → The database only narrows the rows and the code decides. A name affected by this gives no match, not a wrong one.
- [Exact name collisions link the wrong org, for example a host "Protocol Labs" typed for another group] → Accepted with the exact-match rule (Dec 14, Vova). The submitter can rename the host.
- [A member is marked going because someone else named them, a member submitter or a partner key] → Product rule R12. The member can say not going, and that now sticks. Partner keys are included (decided 2026-12-15).
- [Team attendance and the events-app guest sync ignore "not going" records] → Out of scope. Team attendance cannot remove host or linked rows ("locked"), and it adds a member only through a team lead's explicit action.
- [`modifyPLEventGuestByLocation` writes rows again without `associationUid`] → Existing behaviour. The next `syncNamedGuests` sets the link and flags on the existing row again. Not changed here.
- [Two more queries per list page and per drawer read] → Both are indexed lookups on name. `Team.name` is unique. `Member.name` has no index, so the members query scans: about the same cost as the existing member search. Add an index on `lower(name)` only if it shows up in latency.

## Migration Plan

1. Deploy: the migration creates the table and the column. Then the new code serves `match` and writes host links and "not going" records.
2. No data step. Existing links get `fromHostName = false`, and no record exists, so nothing changes until a write.
3. Rollback: revert the code. The table and the column stay unused.

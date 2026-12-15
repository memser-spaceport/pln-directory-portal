# Tasks

Every new test must fail without its code change. After each group, break the change on purpose (drop the visibility filter, the trim, the `fromHostName` filter, the "not going" check, and so on), run the spec, see the named test fail, then restore. Record the result in the PR. Run jest on Node 22 (`source ~/.nvm/nvm.sh && nvm use 22`). Run tsc 5.6 directly if `yarn typecheck:api` reports nothing.

## 1. Host match contract and matcher (LAB-3637)

- [x] 1.1 In `libs/contracts/src/schema/pl-event-details.ts` (leaf, zod only) add `PLEventHostMatchSchema` and a response-only `PLEventReadDetailsSchema` (`host` and `coHosts` items extended with `match`; `PLEventDetailsPartySchema` and `PLEventDetailsSchema` unchanged). Use it in `ResponsePLEventDetailSchema.details` (`pl-event-attendance.ts`), and add `match` to `host` and `coHosts` items in `ResponsePLEventListItemSchema` (`pl-event-list.ts`). Verify: a contract spec parses the design D1 list and detail examples and a stored `details` object with no `match`, and tsc passes.
- [x] 1.2 Extend `pl-events/fixtures/in-memory-prisma.ts` so the real member and team `where` can run. Add the relations `member.image`, `member.memberApproval`, `member.policyAssignmentsV2` (with nested `policy.policyPermissions.permission`), `member.memberPermissionsV2` (with `permission`) and `team.logo`, plus the tables they read, and a per-model call counter for `findMany`. Verify: a fixture spec finds an approved member and leaves out a rejected one with `directoryVisibleMemberWhere()`.
- [x] 1.3 Add `apps/web-api/src/pl-events/pl-event-host-match.ts` with `hostKey`, the pure `pickHostMatch` and `HostMatcher.resolve(db, names)` (design D2, D3). Verify with `pl-event-host-match.spec.ts` (in-memory fixture): trim and case ("␠protocol labs"); exactly one team; exactly one member, with and without a photo (`image: null`); two members; member and team tie; no hit; "Anuj" vs "Anuj Example"; an `INACTIVE` duplicate team does not block the live one; an `L0` team, a deleted member and a rejected member never match; a row the database returned for another key (for example "Protocol_Labs") is dropped; an empty or missing name gives `null` and no query; any number of names makes at most one members query and one teams query.
- [x] 1.4 Wire the matcher into `PLEventsService.listPLEvents` and `toEventListItem` (design D4). Verify in `pl-event-list.spec.ts`: `host.match` and `coHosts[].match` are set; `host.name`, `host.logo` and `coHosts[].name` are unchanged; an event with no host has `host: null`; a page of 50 events makes one members query and one teams query; a page with no host names makes none.
- [x] 1.5 Wire it into `getPLEventDetail` and `toPLEventDetail` (`PLEventDetailParts.hostMatches`). Verify in `pl-event-detail.spec.ts`: `details.host.match` and `details.coHosts[].match` are set; `sponsors` has no `match`; a signed-out viewer and a signed-in member get the same match; an event synced from the events app (details only in `additionalInfo`, no `hostName` column) matches like a new one.
- [x] 1.6 Update `docs/EVENTS.md`: add `match` to the list example and a note on the match rule (exact name after trim, ignoring case; one visible member or team; same for every viewer). Verify: the example parses with `ResponsePLEventListItemSchema`, using the 1.1 contract spec.

## 2. Schema and migration (LAB-3638)

- [ ] 2.1 In `apps/web-api/prisma/schema.prisma` add the `PLEventGuestOptOut` model (design D7) with back-relations `PLEvent.guestOptOuts` and `Member.eventGuestOptOuts`, and `PLEventAssociation.fromHostName Boolean @default(false)`. Do not run `prisma format` on the file. Run `prisma generate`. Verify: `npx prisma validate` passes and tsc passes.
- [ ] 2.2 Generate `apps/web-api/prisma/migrations/<timestamp>_pl_event_host_links/migration.sql` with `npx prisma migrate diff --from-schema-datamodel <HEAD copy of schema.prisma> --to-schema-datamodel apps/web-api/prisma/schema.prisma --script`. Verify: the SQL has only `CREATE TABLE "PLEventGuestOptOut"`, its unique and member indexes, two `ON DELETE CASCADE` foreign keys and `ALTER TABLE "PLEventAssociation" ADD COLUMN "fromHostName" BOOLEAN NOT NULL DEFAULT false`, with no `DROP` and no other table. Apply it to a scratch PGlite database next to an existing `PLEventAssociation` row, and check that the row reads `fromHostName = false`.
- [ ] 2.3 Extend the in-memory fixture with the `pLEventGuestOptOut` table and delegate (`createMany` honouring `skipDuplicates` on `eventUid` + `memberUid`, `deleteMany`, `findMany`). Verify with a fixture spec: a duplicate pair is stored once.
- [ ] 2.4 Update `docs/DATABASE_SCHEMA.md` (new table, new column) and the `apps/web-api/src/pl-events` line in `AGENTS.md` (host match on read, derived host links, "not going" record). Verify: the doc names match `schema.prisma`.

## 3. Host links on write (LAB-3638)

- [ ] 3.1 Limit `replaceAssociations` to sent links (`deleteMany` where `fromHostName: false`). Verify in `pl-event-write.service.spec.ts`: an edit that sends `associations` replaces the sent links and keeps a derived `HOST` link and its guest row.
- [ ] 3.2 Add `syncHostLinks(saved, tx)` to `PLEventWriteService` and call it in `createEvent` and `updateEvent` before `syncNamedGuests` (design D5). Verify in `pl-event-write.service.spec.ts`:
  - host " jane DOE " links Jane as `HOST`; a co-host links as `CO_HOST`;
  - a team host, a member and team tie, two members and an unknown name link nobody;
  - changing the host from Jane to John moves the link and the guest row;
  - a sent `SPEAKER` plus a derived `HOST` gives both links; a sent `HOST` to Jane plus host "Jane Doe" gives one link;
  - an edit without `associations` keeps both kinds, and the guest row keeps its `createdAt`;
  - the member form, MCP and partner-key actors all derive.
- [ ] 3.3 Verify going on approval in `pl-event-write.service.spec.ts` (design D5 step 3):
  - a pending event with member host Jane, approved through `decide`, gives Jane one guest row with `isHost: true`, and the submitter has no row;
  - a team host gives no row to the team's members or lead;
  - a virtual event gives no row;
  - reject and delete remove Jane's row.

## 4. "Not going" stays (R14)

- [ ] 4.1 In `syncNamedGuests` read the event's `PLEventGuestOptOut` rows for the named members in one query, and skip a member with a record and no guest row. Verify in `pl-event-write.service.spec.ts`: a named host with a record gets no row on approval, edit or re-approval; a named member with a record who still has a row keeps it and gets their flags.
- [ ] 4.2 In `PLEventGuestsService.deletePLEventGuests` write the records inside its transaction: the event pairs, and for a full-gathering delete the member's deleted event rows (add `memberUid` to the pre-read select). Do this for the member and for a directory admin acting for them. Verify in `pl-event-attendance.spec.ts` ("Not going"): records are written for `events: [A]` (A only) and for `events: []` (every event row at that gathering, not the location-only row), and an admin removal writes a record for the removed member.
- [ ] 4.3 In `modifyPLEventGuestByLocation` write records for the window events the member had and dropped, and clear them for the selected ones, in its transaction. In `createPLEventGuestByLocation` with `events`, clear them for those events. Verify in `pl-event-attendance.spec.ts`: dropping B from the plans form records B; selecting B again clears it; `POST .../guests` with `events: [B]` clears it.
- [ ] 4.4 Add an end-to-end in-memory spec, with the write service and the guest service on one fixture:
  - approve an event with member host Jane; Jane is going with the host flag;
  - Jane posts not going; the submitter edits; an admin rejects and approves again; Jane is still not going;
  - Jane posts going; the submitter edits; Jane is going with `isHost: true`.
    Verify: the spec fails when the check in 4.1 or the write in 4.2 is removed.

## 5. Specs and checks

- [ ] 5.1 Run the touched specs (`pl-event-host-match`, `pl-event-list`, `pl-event-detail`, `pl-event-write.service`, `pl-event-attendance`, the contract and fixture specs) and tsc 5.6 on `apps/web-api/tsconfig.build.json`. Compare the tsc error count with a clean `origin/lab-3616` baseline, and report baseline errors apart from new ones. Verify: no new errors and every touched spec is green.
- [ ] 5.2 Run `npx -y @fission-ai/openspec@latest validate lab-3616-event-hosts --strict` and `npx prettier --check` on the change's `.md` files. Verify: both pass.

## Workflow follow-up

- FE (LAB-3639) reads `match` from the list `host`/`coHosts` and the detail `details.host`/`details.coHosts`, and builds `/members/<uid>` or `/teams/<uid>`.
- QA on the `lab-3616` feature env: AC10 (an old event and a new event with the same host give the same match), and AC12 to AC14 with a real member host.
- Archive the change into `openspec/specs/irl-event-details` and `openspec/specs/irl-event-attendance` in the PR that merges the code, then re-run `validate <capability> --type spec`. The archive appends ADDED requirements at the end of the spec; reorder if needed.

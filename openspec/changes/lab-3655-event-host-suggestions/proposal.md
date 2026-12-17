## Why

The Submit Event form's host and co-host fields are free text. People type "Protocol Labs" or a colleague's name with a typo or a different spelling, and then the name links to nobody on the event page (LAB-3637 links a host only when the name equals one visible member or team). LAB-3655 lets the form suggest existing members and teams while a name is typed, so the saved name is the directory name.

## What Changes

- New `GET /v1/irl/events/hosts?query=` (LAB-3655): up to 8 members and teams whose name contains the query, as `{ items: [{ kind, uid, name, image, team }] }`.
- Signed-in members only (401 otherwise), 404 while `EVENTS_LOCAL_SUBMIT_ENABLED` is off, not cached, normal rate limit, like the other form lookups.
- Same people and teams as the host match: visible members, live public teams. Names that start with the query come first, then names with a word that starts with it, then the rest; A to Z ignoring case inside each group.
- Scope change (2026-12-17): a pick is saved by uid. The event body takes `hostLink` and `coHosts[].link` (`{ kind, uid }`), kept only when that member or team is visible and its name is the sent name (or the event already has this name with this link). Edits that send no link keep it while the name stays.
- Reads match a saved link first (visible only, no fallback to the name for a hidden one), else the name rule. The event read returns the visible saved links (`details.host.link`, `details.coHosts[].link`, and `hostLink` / `coHosts[].link` for the editor). The LAB-3638 host links and going rows follow.
- Namesakes are all suggested; the member's `team` tells them apart.
- Links are stored in `PLEvent.privateDetails` (already private): no schema change, no migration, no backfill. Old events and typed names work as before.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `irl-event-details`: a host suggestions lookup for the submit form, saved host links on write and read, and the name rule only for rows with no saved link.
- `irl-event-attendance`: a picked member host is linked and going.

## Impact

- `libs/contracts`: `PLEventHostSuggestionSchema`, `ResponsePLEventHostSuggestionsSchema` (`pl-event-body.ts`) and the `searchPLEventHosts` route (`contract-pl-events.ts`).
- `apps/web-api/src/pl-events`: `pl-event-host-suggestions.service.ts` (new), the route in `PLEventFormHelpersController`, the provider in `PLEventsModule`; `pl-event-host-match.ts` exports its member and team filters.
- `libs/contracts`: `PLEventHostLinkSchema`, `link` on `PLEventReadPartySchema` (`pl-event-details.ts`); `PLEventBodyHostLinkSchema`, `hostLink`, `coHosts[].link` (`pl-event-body.ts`); editor `hostLink` and `coHosts[].link` (`pl-event-attendance.ts`).
- `apps/web-api/src/pl-events`: `HostMatcher` resolves links and names in the same two queries; the write path decides which links to keep (`keptHostLink`); detail and list reads pass the saved links.
- No schema change, no migration, no new dependency.
- Frontend: the submit form calls the route while a host or co-host name is typed, puts the chosen `name` in the field and sends `{ kind, uid }` as that row's link; the edit form sends back the links it read.

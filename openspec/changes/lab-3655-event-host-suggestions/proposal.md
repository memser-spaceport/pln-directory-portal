## Why

The Submit Event form's host and co-host fields are free text. People type "Protocol Labs" or a colleague's name with a typo or a different spelling, and then the name links to nobody on the event page (LAB-3637 links a host only when the name equals one visible member or team). LAB-3655 lets the form suggest existing members and teams while a name is typed, so the saved name is the directory name.

## What Changes

- New `GET /v1/irl/events/hosts?query=` (LAB-3655): up to 8 members and teams whose name contains the query, as `{ items: [{ kind, uid, name, image, team }] }`.
- Signed-in members only (401 otherwise), 404 while `EVENTS_LOCAL_SUBMIT_ENABLED` is off, not cached, normal rate limit, like the other form lookups.
- Same people and teams as the host match: visible members, live public teams. Names that start with the query come first, then names with a word that starts with it, then the rest; A to Z ignoring case inside each group.
- A suggestion is left out when its name, saved as a host, would not match it: two visible members or teams with that name, or a name stored with stray spaces.
- Hosts stay free-text names. The event body gets no uid, the host match rule does not change, and there is no schema change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `irl-event-details`: a host suggestions lookup for the submit form (new requirements; the existing host match requirements stay as they are).

## Impact

- `libs/contracts`: `PLEventHostSuggestionSchema`, `ResponsePLEventHostSuggestionsSchema` (`pl-event-body.ts`) and the `searchPLEventHosts` route (`contract-pl-events.ts`).
- `apps/web-api/src/pl-events`: `pl-event-host-suggestions.service.ts` (new), the route in `PLEventFormHelpersController`, the provider in `PLEventsModule`; `pl-event-host-match.ts` exports its member and team filters.
- No schema change, no migration, no new dependency.
- Frontend: the submit form calls the route while a host or co-host name is typed and puts the chosen `name` in the field.

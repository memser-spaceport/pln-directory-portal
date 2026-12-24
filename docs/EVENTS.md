# Events

Events are `PLEvent` rows in the Directory database. This page covers which events a read returns, the events list
endpoint, submitting an event and the submit form's lookups. Attendance ("I'm going") and gatherings are described in the OpenSpec specs `irl-event-attendance` and
`irl-event-details`.

## Which events are visible

An event has a `status`: `DRAFT`, `PENDING`, `APPROVED` or `REJECTED`. Every event read returns only events that are
`APPROVED` and not deleted: the events list, upcoming events, gathering events, the event read, home, the digest
page, search, AI search, MCP event tools, profile events, recommendations and push notifications.

The rule lives in one place, `apps/web-api/src/pl-events/pl-event-visibility.ts`:

```ts
import { VISIBLE_PL_EVENT_WHERE } from '../pl-events/pl-event-visibility';

await this.prisma.pLEvent.findMany({ where: { ...VISIBLE_PL_EVENT_WHERE, locationUid } });
```

- A new `prisma.pLEvent` read spreads `VISIBLE_PL_EVENT_WHERE` into its `where`. Raw SQL uses `visiblePLEventSql('e')`.
- A read that must see other events (the sync, a write path) says why in a `// pl-event-visibility: <reason>` comment
  right above the call.
- `pl-event-visibility.spec.ts` scans the source and fails for a `pLEvent` read that has neither.
- A read that returns whole `PLEvent` rows passes them through `withoutPrivateEventFields`. It removes the columns
  only the submitter, a directory admin and a curator read: `submitterUid`,
  `sourceTeamUid`, `reviewedAt`, `reviewNote` and `privateDetails`.

The global search index (`event` in OpenSearch, filled by `lambda/lambda-opensearch-sync`) holds approved, non-deleted
events only. An event that stops being visible is removed from the index on the next run of the Lambda. Deploy the
Lambda after the migration that adds `PLEvent.status`, because its query reads that column. `GET /v1/global-search/all` matches events on name, description, short description, location and `additionalInfo` (tags,
host, agenda), but shows only the first four as matches: `additionalInfo` is indexed as a JSON string. The frontend
opens an event result on the LabOS All Events page (`/events/all?event=<uid>`), not on the index's `eventUrl`.

## Which gatherings are listed

`GET /v1/irl/locations` (the IRL Gatherings list) returns every gathering that is not deleted and has at least one
visible event. A gathering that a new event creates is listed as soon as that event is approved; one whose events are
all drafts, pending, rejected or deleted is not. Gatherings with a `priority` come first, lowest first, then the ones
without, each group by name. `priority` only orders the list; nothing sets it when a gathering is created.

## Event fields

Time zone, format, access, tags, host name, venue address and position, the all-day flag and the registration and
meeting links are typed `PLEvent` columns (see `docs/DATABASE_SCHEMA.md`). Co-hosts, sponsors, the host logo, tag
colours, the agenda and the map link stay in `additionalInfo.details`. `GET /v1/irl/events/:uid` returns both as one
`details` object, plus `timezone`, `allDay`, `venue`, `registrationUrl` and `meetingUrl`.

Both events-service sync paths (the queue consumer and `POST /v1/irl/events/sync`) write the typed columns through
`mapEventColumns` (`pl-event-columns.mapper.ts`). `POST /v1/irl/events/sync` with `detailsOnly: true` fills them on
events that already exist.

## List events

```
GET /v1/irl/events
```

Auth: optional user token. Not cached.

Returns approved events, earliest start first. With no date filter it returns only events that have not ended.

| Query          | Meaning                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `page`         | Page number, from 1. Default 1.                                                                                                                  |
| `limit`        | Page size, 1 to 100. Default 50. A larger value answers 400.                                                                                     |
| `search`       | Text matched on the event name and the host name, ignoring case.                                                                                 |
| `city`         | The gathering's city, for example `Lisbon`.                                                                                                      |
| `format`       | `IN_PERSON`, `VIRTUAL` or `HYBRID`.                                                                                                              |
| `accessOption` | `OPEN`, `INVITE` or `PAID`.                                                                                                                      |
| `tag`          | A tag name, exact.                                                                                                                               |
| `host`         | A host name, ignoring case.                                                                                                                      |
| `featured`     | `true` or `false`.                                                                                                                               |
| `from`, `to`   | Events that overlap this range, ended events included. A date (`2026-07-01`) or an ISO date-time with an offset. A date is the whole day in UTC. |
| `going`        | `true`: only the events the signed-in member is going to. Answers 401 with no user token.                                                        |

`city`, `format`, `accessOption`, `tag` and `host` can be repeated (`?city=Lisbon&city=Denver`). An event matches when
it has any one of the values. Different filters combine with AND. A value that is not allowed (an unknown `format`, a
`limit` of 500, a `from` that is not a date) answers 400. A filter that matches nothing answers 200 with no items.

Example:

```bash
curl "http://localhost:3000/v1/irl/events?city=Lisbon&format=IN_PERSON&limit=2"
```

```json
{
  "page": 1,
  "limit": 2,
  "total": 1,
  "items": [
    {
      "uid": "cmabc123",
      "name": "Lisbon Builders Night",
      "slugURL": "lisbon-builders-night-x7k2",
      "type": "IN_PERSON",
      "startDate": "2026-12-01T18:00:00.000Z",
      "endDate": "2026-12-01T21:00:00.000Z",
      "allDay": false,
      "timezone": "Europe/Lisbon",
      "format": "IN_PERSON",
      "accessOption": "OPEN",
      "tags": ["Networking Event"],
      "isFeatured": false,
      "logo": "https://example.org/logo.png",
      "banner": null,
      "host": {
        "name": "Protocol Labs",
        "logo": null,
        "match": { "kind": "team", "uid": "cmteam1", "image": "https://example.org/pl-logo.png" }
      },
      "coHosts": [
        { "name": "Jane Doe", "match": { "kind": "member", "uid": "cmmem7", "image": null } },
        { "name": "Filecoin Foundation", "match": null }
      ],
      "gathering": { "uid": "cmloc456", "city": "Lisbon", "country": "Portugal" },
      "venue": { "address": "Avenida da Liberdade 10", "latitude": 38.7205, "longitude": -9.1453 },
      "goingCount": 12,
      "faces": [{ "uid": "cmmem789", "name": "Ada Example", "image": null }],
      "isGoing": false,
      "externalId": null,
      "websiteUrl": "https://example.org",
      "location": "Lisbon, Portugal",
      "locationUid": "cmloc456",
      "flag": "https://example.org/flags/pt.svg"
    }
  ]
}
```

Notes on an item:

- `timezone` is the event's own time zone, or its gathering's when the event has none.
- `gathering` is null for an event with no gathering (a virtual event). `venue` is null when the event has no
  address and no position.
- A venue position of exactly latitude 0, longitude 0 means no position (LAB-3446): the old events service sends it
  for an event with no address. `mapEventColumns` stores null for it, every read returns null for it, and migration
  `20261130120000_pl_event_null_island_venue` cleared the rows stored before.
- `goingCount` counts distinct members the attendee list shows, as on the event drawer. An invite-only event
  (`type: "INVITE_ONLY"` or `accessOption: "INVITE"`) has `goingCount: null` and no `faces`. The drawer, upcoming
  events, profile events and the digest page hide the attendance of such an event from signed-out viewers.
- `isGoing` is true only for a signed-in viewer who goes to the event.
- `host.match` and each `coHosts[].match` are the directory member or team the name is, or null (LAB-3637). See
  [Host matches](#host-matches).
- `externalId`, `websiteUrl`, `location`, `locationUid` and `flag` are the fields of `GET /v1/irl/events/upcoming`.

## Host matches

The list (`host`, `coHosts[]`) and `GET /v1/irl/events/:uid` (`details.host`, `details.coHosts[]`) give every host and
co-host a `match`: `{ "kind": "member" | "team", "uid", "image" }`, or `null`. The frontend links it to
`/members/<uid>` or `/teams/<uid>`. `image` is the member's photo or the team's logo, or null when they have none.
Sponsors get no `match`. The existing `name` and `logo` fields do not change.

- A name matches when, after trimming and ignoring case, it equals the name of exactly one member or team. There is no
  nickname or partial match: "Anuj" does not match "Anuj Example".
- Zero hits, or two or more (two members, or a member and a team with that name), give `null`.
- Only members and teams that anyone can open count: a member who is not deleted and is approved (or holds
  `member.profile.visible` and is not rejected), and a team that is not deleted (`INACTIVE`) and not `L0`. A hidden
  member or team neither matches nor makes a name ambiguous.
- The match is the same for every viewer, signed in or not.
- The name match is worked out on every read and never stored, so old events, new events and events synced from the PL
  events app behave the same. A response makes at most one members query and one teams query for all its names, saved
  links and email matches (`pl-event-host-match.ts`).
- The order for each host and co-host: the saved link, then the stored email match, then the name.

### Saved host links (LAB-3655)

A host or co-host picked from the submit form's suggestions is saved with that member or team: the body sends
`hostLink` and `coHosts[].link` as `{ "kind": "member" | "team", "uid" }`. The link is stored in `privateDetails`
(`hostLink` with the host name it was saved for, and `link` on each co-host row), never in `additionalInfo`, so the
older reads that return whole event rows do not show it.

- Save: a sent link is kept only when its member or team is visible and its directory name equals the sent name
  (trimmed, ignoring case), or the event already has this name with this link (a member renamed since keeps the link
  on edit). Otherwise the link is dropped with no error, and the name alone is saved. `null` clears a link.
- Edit: a `PATCH` with no `hostLink` keeps the saved host link while `hostName` stays the same (trimmed, ignoring
  case) and drops it when the name changes. A co-host row with no `link` keeps the saved link only when exactly one
  saved co-host row has that name; with two or more rows of one name it gets none. The back office, partner keys and
  the MCP tool, which send no links, keep them this way. Known limit: a co-host row whose link is dropped because two
  or more saved rows share its name falls back to the name rule; a real fix needs row ids.
- Read: a row with a saved link matches that member or team while it is visible, whatever the name rule says, and
  matches nobody while it is hidden or deleted (no fallback to the name). A row with no link uses its email match
  (below), else the name rule above.
  Old events have no links. The host links of LAB-3638 (`HOST` / `CO_HOST`, and going rows) follow the same match.
- `GET /v1/irl/events/:uid` returns each host and co-host's `link` in `details` (`{ kind, uid }` or `null`; `null`
  also while the member or team is hidden). The submitter and a directory admin also get `hostLink` and `coHosts[].link`
  for the edit form to send back. The list returns `match` only, and the curation list and get give co-hosts as
  `{ name, email }`.

### Host emails (LAB-3755)

A host or co-host can also be matched by the email typed for it (`hostEmail`, `coHosts[].email`; `host_email` and
`co_hosts[].email` in the MCP tool). This is decided once, when the event is saved, on every write route.

- The email must be the email of exactly one visible member or team, counted together. A team's email is its
  `contactMethod` when that is one email and nothing else (`mailto:` and case aside). Never its domain, its job emails
  or `Member.teamEmail`. An address two records share matches nobody.
- A member links only when the typed name fits the profile name (`fitsMemberName`). Case and accents are ignored, and
  words are split on spaces and hyphens. One of these is enough:

  - The last words are equal: "Bob Smith" and "Robert Smith". An initial or a title as the last word does not count.
  - Every word of the shorter name fits its own word of the longer one, in any order; a typed single letter fits a word
    it starts. "Jane", "Jane D." and "Doe" fit "Jane Doe", and "Wei Zhang" fits "Zhang Wei". A letter in the profile
    name fits only the same letter: "Morgan Labs" does not fit "Morgan L.". The typed name needs a full word that is
    not a title: "J. D." fits nobody. When the typed name is the longer one, its other words may only be dr, prof, mr,
    mrs, ms, jr, sr, ii, iii or phd: "Dr Jane Doe" fits, "Jane Doe Studio" does not.

  So "Jane Smith" with Jane Doe's email, "Lee Foundation" or "Morgan Labs" with Morgan Lee's, and "Zac" with Zachary
  Stone's link nobody by email.

- A team links when the typed name and the team name share a word (`sharesWord`). Single letters and filler words
  ("the", "and", "of", "for", "foundation", "labs", "network", "dao", "protocol", "inc", "ltd", "team"; the list is
  `FILLER_WORDS`) do not count. A team name of filler words only ("Protocol Labs") counts when the typed name has all of
  them ("Protocol Labs Events"). The start of a word counts when it is the only word typed, has 3 or more letters, and
  starts the first word of the team name.
- Who may link a member this way: a directory admin; anyone with their own account email; a member with
  `member.contacts.read` when the other member shows their email (the rule of the global search email lookup). A
  partner key matches teams by email, and members by name only.
- When the person saving is not the submitter (a directory admin or a partner key edits a member's event), a member is
  linked by email only if the submitter may look that email up too. The submitter reads the event, so an admin's edit
  must not tell them whose address it is. With no submitter (a partner's event), or a deleted one, no member is linked
  by email. Teams, and a member the admin picks from the suggestions, are not limited.
- A match that is not allowed is dropped with no error. That member also does not count as a second record of the
  address. So the caller gets the same answers for a known and an unknown address, in a private draft too.
- The match is stored in `privateDetails` (`hostEmailMatch` with the host name it was saved for, and `emailMatch` on
  each co-host row). No member, partner or public route returns it, only the `match` it gives. Two older reads return
  the raw event row, with `hostEmail` and this match in it: the internal routes (`GET /v1/internals/irl/events/:uid` and
  `GET /v1/internals/members/:uid`, `INTERNAL_AUTH_TOKEN` only), and the answer of a directory admin's
  `DELETE /v1/irl/locations/:uid/events/:eventUid`.
- Edit: the match is looked up again only when that row's name or email changes, with the rights of the person who
  saves (and the submitter's, see above). Any other edit keeps it. A new `hostName` with no `hostEmail` drops it, and
  the old email is not used for the new name, also when a later save sends it back.
- Decision: the email decides only when the name alone gives no single member or team at the save. "Jane Doe", the only
  one, with John Doe's email is Jane: no email match is stored, and John is not linked or going. "Lee", a team, with
  Morgan Lee's email is the team. The email picks between two members named "Alex Kim", and finds the host when nobody
  has the typed name. This narrows requirement 3 of LAB-3755 ("prefer an exact email match over a name match").
- Read: a stored email match comes before the name, so the host shown is the one linked and going. A member who gets the
  typed name later, or a matched member who is renamed, changes nothing until that row is edited. A match whose member
  or team is hidden or deleted later falls back to the name rule.
- Events saved before LAB-3755 have no email match, and there is no backfill. Someone who signs up later, or a team
  that adds its contact email later, is linked only after the row's name or email is edited. Synced events carry no
  host email.

## Submit an event

The routes in this section are on only when `EVENTS_LOCAL_SUBMIT_ENABLED=true`. While it is off they answer 404 and
the events service keeps owning submissions.

```
POST /v1/irl/events
```

Auth: a signed-in member. A request with no session answers 401. People with no LabOS account do not submit in
LabOS.

The server decides the status and returns it:

| Who submits                                                      | Status                                                         |
| ---------------------------------------------------------------- | -------------------------------------------------------------- |
| A member with the `forum.write` permission, or a directory admin | `APPROVED`: the event is visible at once                       |
| Any other member                                                 | `PENDING` (shown as "Submitted"): the event waits for approval |

A `status` in the body is ignored.

Body fields:

| Field                                                        | Required          | Meaning                                                                                                                                                                                             |
| ------------------------------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                                                       | yes               |                                                                                                                                                                                                     |
| `startDate`, `endDate`                                       | yes               | ISO date-time with an offset (`2026-07-24T18:00:00+01:00`), or a day (`2026-07-24`) with `allDay: true`                                                                                             |
| `timezone`                                                   | yes               | IANA name (`Europe/Lisbon`)                                                                                                                                                                         |
| `format`                                                     | yes               | `IN_PERSON`, `VIRTUAL` or `HYBRID`                                                                                                                                                                  |
| `tags`                                                       | yes, at least one | Free text                                                                                                                                                                                           |
| `hostName`                                                   | yes               |                                                                                                                                                                                                     |
| `allDay`                                                     |                   | `true` for dates with no time of day                                                                                                                                                                |
| `accessOption`                                               |                   | `OPEN`, `INVITE` or `PAID`                                                                                                                                                                          |
| `description`                                                |                   | Text or HTML. Stored as safe HTML: paragraphs, headings, bold, italic, underline, strikethrough, lists, alignment, line breaks and `http` / `https` links. Every other tag and attribute is dropped |
| `hostLink`                                                   |                   | `{ kind, uid }` of the member or team picked from the host suggestions, or `null`. See [Saved host links](#saved-host-links-lab-3655)                                                               |
| `hostEmail`, `coHosts[{ name, email?, link? }]`              |                   | The emails go only to the submitter, a directory admin and partner keys with `events:read` (no drafts). They can link the row: [Host emails](#host-emails-lab-3755). `link` as `hostLink`           |
| `websiteUrl`, `registrationUrl`, `meetingUrl`, `locationUrl` |                   | `http` or `https` only                                                                                                                                                                              |
| `contactInfos`                                               |                   | Addresses by platform: `{ "twitter": ["https://x.com/pl"] }`                                                                                                                                        |
| `agenda`                                                     |                   | `{ sessions: [{ name, description?, start_date, end_date, timezone? }], agendaSummary? }`                                                                                                           |
| `address`                                                    |                   | `{ address, city, state, country, latitude, longitude, locationInstructions }`. City, state and country choose the gathering. An event with no city, and a virtual event, has no gathering          |
| `logoUid`, `bannerUid`                                       |                   | `Image.uid` from `POST /v1/images`                                                                                                                                                                  |
| `associations`                                               |                   | `[{ role, memberUid }]` or `[{ role, teamUid }]`, `role` one of `HOST`, `CO_HOST`, `SPEAKER`, `SPONSOR`. A named member shows as going to the event while it is approved                            |
| `draft`                                                      |                   | `true` saves a draft (members only). A draft needs only `name`, the dates and `timezone`                                                                                                            |

Example:

```bash
curl -X POST "http://localhost:3000/v1/irl/events" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Lisbon Builders Night",
    "startDate": "2026-12-01T18:00:00+00:00",
    "endDate": "2026-12-01T21:00:00+00:00",
    "timezone": "Europe/Lisbon",
    "format": "IN_PERSON",
    "tags": ["Networking Event"],
    "hostName": "Protocol Labs",
    "address": { "address": "Avenida da Liberdade 10", "city": "Lisbon", "country": "Portugal" }
  }'
```

Answer, 201:

```json
{ "uid": "cmabc123", "status": "APPROVED" }
```

An invalid body answers 400 and stores nothing. `message` names each problem with its field, separated by `; `
(`"endDate: endDate is before startDate; tags: at least one tag is required"`).

### Your own events

| Route                        | Who                        | What                                                                                                                                                                                                                                                                                              |
| ---------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/irl/events/mine`    | signed-in member           | The events the member submitted, in every status, newest first: `uid`, `name`, dates, `allDay`, `timezone`, `status`, `reviewNote`, `updatedAt`                                                                                                                                                   |
| `GET /v1/irl/events/:uid`    | submitter, directory admin | A non-approved event answers 404 to everyone else. The submitter and a directory admin also get `status` and the edit form's fields (`hostEmail`, `hostLink`, `coHosts` with emails and links, `address`, `agenda`, `contactInfos`, `logoUid`, `associations`). A draft is for its submitter only |
| `PATCH /v1/irl/events/:uid`  | submitter, directory admin | Any subset of the body fields. A missing field keeps its value; `null` clears it. The status does not change, except: `submit: true` sends a draft for approval, and a directory admin may send `status` (`PENDING`, `APPROVED`, `REJECTED`). Others get 403                                      |
| `DELETE /v1/irl/events/:uid` | submitter, directory admin | The event leaves every read. A submitter cannot delete their approved event (403); a directory admin can                                                                                                                                                                                          |

The member routes share one write path with the curation API and the MCP `submit_event` tool:
`PLEventWriteService` (`apps/web-api/src/pl-events/pl-event-write.service.ts`).

### Form lookups

For the submit form. Each route needs a signed-in member (401 without a session) and uses the normal rate limit. Each
answers 404 while `EVENTS_LOCAL_SUBMIT_ENABLED` is off.

| Route                                                       | Answer                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/irl/events/places?query=`                          | Up to 5 suggestions: `[{ text, placeId }]`. Empty `query`: 400                                                                                                                                                                                                                                                                   |
| `GET /v1/irl/events/places/resolve?placeId=` or `?address=` | `{ placeId, address, city, state, country, latitude, longitude, locationUrl, timezone }`. No match: 404. `timezone` is null when the time zone lookup fails                                                                                                                                                                      |
| `GET /v1/irl/events/hosts?query=`                           | Up to 8 members and teams whose name contains `query` (LAB-3655): `{ items: [{ kind, uid, name, image, team }] }`, namesakes included (`team` tells members apart; send the pick as `hostLink` or `coHosts[].link`). See `openspec/specs/irl-event-details/spec.md`. Blank or over 100 characters: 400. Under 2: `{ items: [] }` |
| `POST /v1/irl/events/agenda/parse`                          | Body `{ text, startDate, endDate, timezone }`. Answer `{ sessions: [{ name, description, start_date, end_date, timezone }], message }`. A session with no end lasts one hour. With no sessions, `message` says what is missing. Model not reachable: 503                                                                         |

The venue routes use `GOOGLE_PLACES_API_KEY` (Places, Geocoding and Time Zone APIs). Agenda parsing uses the API's
AI provider (`EVENT_AGENDA_PARSE_AI_PROVIDER` overrides it). A failed model call logs the model, the error class, the HTTP status and the
provider's error type and code, never the agenda text (LAB-3443).

## Calendars

A member saves a named set of All Events filters as a calendar and follows focus areas, cities and other members'
shared calendars (LAB-3664). The API stores and guards the filters (`focus` FA1..FA4, `city`, `host`, `topic`); no route
returns a calendar's events or their count. The frontend runs the All Events filter over a calendar's filters, so its count and
next date match All Events. Contract: `libs/contracts/src/lib/contract-pl-event-calendars.ts`. Rules:
`openspec/specs/event-calendars/spec.md`. No route is cached.

| Route                                          | Who              | What                                                                                                                                                                                                                                           |
| ---------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/irl/events/facets`                    | user token       | `{ cities, hosts }`, each `[{ name, count }]`: every city and host name on visible events, past ones included, highest count first (LAB-3712). Does not depend on the submit flag                                                              |
| `GET /v1/irl/calendar-notifications`           | anyone           | `{ inApp, email }`: which calendar notifications are on (LAB-3751). `Cache-Control: no-store`                                                                                                                                                  |
| `GET /v1/irl/calendars/mine`                   | signed-in member | `{ created, followed: { focusAreas, cities, calendars } }`. A followed calendar that is private again, or deleted, is left out                                                                                                                 |
| `POST /v1/irl/calendars`                       | signed-in member | 201 with the calendar. At most 50 per member. `uid`: 16 random bytes in base64url (22 URL-safe characters)                                                                                                                                     |
| `GET /v1/irl/calendars/:uid`                   | by visibility    | `PRIVATE`: owner only (404 to others). `MEMBERS`: any signed-in member (401 signed out). `LINK`: anyone. Errors never carry the name                                                                                                           |
| `PATCH /v1/irl/calendars/:uid`                 | owner            | Any of `name`, `description` (`null` clears), `filters` (replaces all four lists), `visibility`. 404 to anyone else                                                                                                                            |
| `DELETE /v1/irl/calendars/:uid`                | owner            | Deletes the calendar and every follow of it in one transaction. 404 to anyone else                                                                                                                                                             |
| `POST /v1/irl/calendar-follows`                | signed-in member | Body `{ type: FOCUS_AREA \| CITY \| EVENT_CALENDAR, value }`, 201 `{ following, type, value }`. Your own calendar: subscribes you again. Private or unknown calendar: 404. At most 100 cities. Two parallel follows of one key both answer 201 |
| `DELETE /v1/irl/calendar-follows?type=&value=` | signed-in member | 200 `{ following: false, type, value }`, also when nothing was followed. Your own calendar: no more notices about it                                                                                                                           |

A calendar is `{ uid, name, description, filters, visibility, owner, isOwner, isFollowed, createdAt, updatedAt }`.
`owner` is `{ uid, name, image }`, or null when the directory does not show the owner. A city is one follow whatever its
case; the first spelling is kept. `isFollowed` is true for a member who follows the calendar and for an owner who gets
notices about it (the default, `PLEventCalendar.ownerNotified`); an owner has no `Follow` row for it.

### Calendar notifications

`EVENT_CALENDAR_IN_APP_ENABLED` and `EVENT_CALENDAR_EMAIL_ENABLED` are off unless `true` (any letter case), and email is
off while in-app is off. The pages read them from `GET /v1/irl/calendar-notifications`, so their texts match what is sent:
its `email` is true only when the emails really go (`EVENT_CALENDAR_EMAIL_DRY_RUN` is `false`).

For notifications the API itself decides which events a calendar holds: `calendarFacets` and `matchesCalendar` in
`libs/contracts/src/pl-event-calendar-match.ts`, over an events list item, with the calendar page's rules. A
`FOCUS_AREA` or `CITY` follow becomes filters through `followToFilters`. Do not use the query of `GET /v1/irl/events` for this: it
reads the main host only and compares tags with their case. The frontend has its own matcher, so both repos keep the same
`pl-event-calendar-match.cases.json` and run it: change a rule and the file in both.

While in-app is on, `PLEventCalendarScanJob` scans every minute (LAB-3751):

1. **Find.** One SQL statement lists the events whose `updatedAt`, or whose gathering's name or time zone, differs from
   `PLEventCalendarSnapshot`, and the snapshots whose event is deleted or rejected. Only those events are read. There is
   no hook in the write paths, so a new one needs nothing, but it must set `updatedAt` (Prisma does; raw SQL must).
2. **Decide** (`pl-event-calendar-changes.ts`). NEW, UPDATED (date, time or place) or REMOVED (deleted, or
   rejected after it was approved), once the last edit is 2 minutes old. An event's end, and an edit of tags, hosts, name
   or text, say nothing. Events have no cancelled state, so a notice says "was removed from Events", never "cancelled". A
   removal says nothing while a copy is shown: a visible event that is not over, with the same name (case and outer spaces
   aside) and the same start day, each in its own event's time zone.
3. **Claim** (`pl-event-calendar-recipients.ts`). Followers and subscribed owners of matching calendars. A soon change
   (the email rule: start, or old or new start, before the member's next Monday 08:00) gets one `PLEventCalendarNotice`
   per member, 5 per member and UTC day, then one summary. A later change is held in `PLEventCalendarWeeklyItem` for
   that Monday's in-app summary. Changes stay in `PLEventCalendarChange` for 90 days.
4. **Refresh the web app.** After the commit and before the first notice, a scan that found a change calls the web app's
   `POST /api/revalidate` once with the tag `all-events` (`CacheService.revalidateTags`, `WEB_UI_BASE_URL`,
   `REVALIDATE_API_TOKEN`): the web app keeps the events list for 5 minutes, and a notice would name a date its pages do
   not show yet. One second later it opens `/events/all` and `/api/events/past` at the same time
   (`WEB_EVENTS_LIST_PAGES`, `CacheService.warmPages`, signed out): the web app answers with the old list and starts to
   read the new one. That may end just after the first notice, so a member who is very quick can still see the old date
   once. The pause lets the dropped tag reach all regions of its host. It does not when the first call was not made (a
   variable is not set). Each call has 2 seconds, so the notices wait at most 5; a failed call is one error in the log,
   a page over its 2 seconds one info line (expected on a cold cache). A silent fill, a scan with no change (an edit of
   tags or text is none) and claims left by a stopped pod make no call.
5. **Send** (`pl-event-calendar-notice.ts`), after the commit. `sentAt` is set first, so a failed notice is lost, never
   doubled. Claims of another scan are left alone until they are 30 seconds old, as that pod may still wait for the web
   app. Claims a stopped pod left are sent for 30 minutes, after the member and the event are checked again; one that is
   not true any more, or older, gets `skippedAt` and does not count toward the 5 or the summary of the day. While the
   event is in review or a draft again its claim waits. From Monday 08:00 to the end of that Monday in the member's
   zone, one summary "New events this week" goes if any held item is still true.

Only who subscribed before the change was made is told (`changedAt`: the event's last edit, or its gathering's when the
gathering was renamed; the scan's time for a row gone from the database). A row keeps only its last edit, so an unrelated
edit between the change and the scan moves that time forward. Two things have no stored time at all and count as they are
at the scan: an owner who turns their notices back on, and an owner who edits a calendar's filters.

The hosts of an event are left out by its `HOST` / `CO_HOST` links and `isHost` guests. An event pulled from the events
service has no host links until the backfill or an edit makes them, so until then its hosts are told about it like anyone
else. The pull does not run while `EVENTS_LOCAL_SUBMIT_ENABLED` is on.

An advisory lock lets one instance scan. The first scan, and one more than 30 minutes after the last
(`CALENDAR_SCAN_MAX_GAP_MS`), only fills the snapshot, so an outage or the switch gives no backlog. **Never
put a calendar's name, uid or owner in a notice:** a private calendar's name is its owner's only.

`pl-event-calendar-scan.spec.ts` and `pl-event-calendar-email.spec.ts` run in memory. To run them on Postgres too, migrate
an empty local database whose name ends in `_test` and set `EVENT_CALENDAR_TEST_DATABASE_URL` to it: its tables are
emptied before each test, so run them with `--maxWorkers=1`: two suites at once empty each other's tables.

### Calendar emails

The emails of Figma 13642:1002 (LAB-3751 stage 2), in `pl-event-calendar-email.service.ts`, the templates in
`pl-event-calendar-email.ts`. While the email is on, the scan also writes a `PLEventCalendarEmailItem` per member and
change with the recipients of step 3. Each item has two lanes: right away and weekly.

- **Right away** (`runInstant`, every minute, `EVENT_CALENDAR_INSTANT_EMAIL_CRON`): S1 for a new event, S2 for a new date,
  time or place or a removal, one email per event, when the event (S2: its old or new start) starts before the member's
  next weekly send (`nextWeeklySend`, Monday 08:00 their time), or for any event of an "As it happens" calendar. After 3
  in the member's day the rest are held, and the next hourly run sends them as one combined email (`combined:<hour>`),
  naming only calendars not set to off. A held item does not expire by age.
- **Weekly** (`runHourly`, `EVENT_CALENDAR_EMAIL_CRON`, default 5 past every hour): S3 from Monday 08:00 to the end of
  that Monday in the member's zone, once per ISO week (`weekly:<week>`), with everything since the last one from weekly
  calendars, the right-away ones included, written before that Monday 08:00 (later ones wait for next Monday). It also
  tells the events of "As it happens" calendars that no right-away email told or holds; when a right-away email told an
  earlier change, only what came after it, compared with what that email told (`sinceInstant`). The weekly and combined
  emails list 10 events in all, removed ones first (the linked page does not show them; more than 10 also go into "And N
  more", so Gmail does not clip the email), then new ones, then
  other updates, then "And N more" to `/events/calendars`; the subject counts all.
- **What it tells**: what the member last knew in that lane next to the event now (the weekly email: as the last scan
  recorded it, `PLEventCalendarSnapshot`, LAB-3790). Added then removed, or changed back,
  is nothing; an event that is over is dropped; one in review waits. An event that was new to the member and that no
  email told yet is told as new (S1) with what it is now. Recipients are matched once per distinct change, not per
  member and event. Recipients and calendar names are asked again at
  send time, as of the change. A calendar is named only to someone who can open it: its owner, or a calendar that is not
  private. Dates and times are in the event's zone.
- **Words** (LAB-3791): S1, S2 and the removed email have the heading only (no line on why they did not wait for
  Monday). S3's heading is "New events this week" (subject and count subline unchanged), and its reason sentence names
  only the calendars that brought something into it: up to 3 in full, from 4 on "the A, B and N other calendars";
  "You're subscribed to", also for owners. S1 and S2 name the one calendar their heading names; the combined email
  keeps its words. "Change frequency" (to Email preferences,
  `/settings/email#event-calendars`) and the weekly subject, heading and subline are in `CALENDAR_EMAIL_COPY`. A place
  is the venue, then the city unless the venue names it as whole words (`fullPlace`); a list row for a new street in the
  same city shows the whole place, so it never reads "X (was X)". An edit after which the place reads the same
  (`samePlaceWords`) is no place change for the emails; the scan's rule and the in-app notice are unchanged.
- **Member zone** (`memberEmailZone`): only WHEN it goes. From the profile location and moment-timezone's zone points:
  the point nearest to the member (any country) gives the clock (offsets in January and July), and the member's country
  zone with that clock is used (the more populous one first; else the country's nearest point). No country:
  `America/New_York`. 63 of 66 test cities right; Kansas City, San Antonio and Calgary are an hour off.
- **Frequency** (`PLEventCalendarEmailSetting`, no row = weekly): weekly, as it happens or off, per calendar; the highest
  of an event's calendars wins. Unfollowing a calendar deletes its row, so subscribing again starts weekly. The footer
  "Unsubscribe" is `NotificationSetting.calendarUpdateEmailsEnabled`.
- **Once**: the plan is made under an advisory lock; then each email is claimed (`PLEventCalendarEmail`, unique member +
  `sendKey`) with its items closed in its own small transaction right before it is sent, and SES is called after that
  commit with no SDK retries. The claim takes every planned item or none: an item closed or held by another run since
  the plan undoes it, and a right-away email never takes a held item. An error on one email is logged and the run goes on; before SES was called the email is
  released (row deleted, items open). A row left `CLAIMED` counts as sent. An error SES surely did not take is tried 3 times; then the row is `FAILED`, its items open again and its key is
  freed (`<key>#failed:<uid>`) for up to 3 runs. A database error on that `FAILED` write is tried 3 times, and each try changes
  only a row still `CLAIMED`; the run tries it once more after its other emails, and then the row stays `CLAIMED`
  (LAB-3790). A weekly email takes the items up to the last scan, also after 08:00, so next Monday does not tell them
  again; an event the scan changed after that read, or shown now and not recorded (or the reverse), waits. When the last
  scan is more than 30 minutes old, it tells the event as it is now.
- **Switch-on**: by default only subscriptions from the first real run on count (`emailSendingStartedAt`, one place:
  `calendarEmailSubscribedFrom`). The first real run closes every older item; right-away items older than 2 days go only
  in the weekly email. A real run more than 3 days after the last real run (`lastRunAt`; a dry run does not count)
  closes every open item but those of the last 10 minutes, so time off or in a dry run gives no backlog.
- **Off and dry run**: off unless `EVENT_CALENDAR_EMAIL_ENABLED` is `true` (and in-app on); a dry run unless
  `EVENT_CALENDAR_EMAIL_DRY_RUN` is `false`, which logs counts and member uids and writes nothing. Before the first
  real run the default rule lets no subscription in, so the scan's dry run also logs "if every subscription counted, N
  members would get items for M changes" (counts only), to decide that rule on real numbers. These lines are written
  with `logger.log('info', text)`: web-api's winston logger drops a bare `logger.log(text)`. `IS_EMAIL_ENABLED`
  gates SES as for activation emails. The 7-day activation gap does not apply. Each process logs its mode once
  ("Calendar emails: mode off" / "mode dry run (nothing is sent)" / "mode on", "on, IS_EMAIL_ENABLED is not true:
  previews only, no SES"), and the first real run logs "Calendar emails: first real run, sending starts now, N open
  items closed" after its commit: the line to look for when the email is switched on.
- **Images**: the covers (`email-event-cover-<set>-<n>-wide@2x.jpg`, `-square@3x.jpg`) and icons are in the frontend's
  `public/images/email/`, so they ship with a frontend release before the backend sends. An event banner is used only
  when it is https PNG or JPEG.

| Route                                                             | Who                 | What                                                                                                                                                                                                                              |
| ----------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/notification/settings/:memberUid/calendar-update-emails` | the member themself | `{ memberUid, calendarUpdateEmailsEnabled, calendars: [{ kind, value, name, own, frequency }] }`: the calendars they can open, in "Your calendars" order (own ones only while their notices are on). 403 for anyone else          |
| `PUT /v1/notification/settings/:memberUid/calendar-update-emails` | the member themself | Any of `{ calendarUpdateEmailsEnabled }`, `{ all: WEEKLY \| INSTANT \| OFF }`, `{ calendars: [{ kind, value, frequency }] }`; answers the GET body. A calendar not listed: 400                                                    |
| `POST /v1/calendar-update-emails/read`                            | signed token        | `{ email, scope: calendar \| all, calendarName, calendarUpdateEmailsEnabled, frequency }`. Changes nothing                                                                                                                        |
| `POST /v1/calendar-update-emails/stop`                            | signed token        | Same body. A calendar token sets it off and keeps the old frequency (also for a calendar made private that is still followed, unnamed); an all token turns the emails off. Token also in the query for List-Unsubscribe one-click |
| `POST /v1/calendar-update-emails/resume`                          | signed token        | Same body. A calendar token restores the kept frequency (weekly if none), never the member-wide switch                                                                                                                            |

#### Preview for QA (feature envs only)

`POST /v1/service/calendar-emails/preview` (`Authorization: Basic <INTERNAL_SERVICE_SECRET>`) answers the emails some
members would get, rendered, and sends nothing. It is a 404, as an unknown route, unless
`EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED` is exactly `true`. **Never set it on prod**: the HTML holds the names of private
calendars (to their owners) and live signed stop links.

- Body: `{ memberUids: 1 to 20, at? }`. `at` is an ISO time with an offset (`2027-01-11T13:05:00Z`): the plan is made as of
  then, so the member's next Monday 08:05 shows their weekly email on any day. Anything else is a 400, also a date that
  does not exist, a year outside 2000 to 2100 or a uid with other characters than letters, digits, `_` and `-`.
- Answer: `{ emails: [{ memberUid, kind: instant | combined | weekly, sendKey, subject, preheader, html, text }], held: [{ memberUid, eventUid }] }`. `held`: events past the 3 a day. A member with nothing to get is not in it.
- The plans and the rendering are the real run's. It only reads, in a `READ ONLY` transaction: no lock, claim, closed or
  held item, state or SES call. The email switches do not matter to it, but the scan writes items only while the email is
  on or in a dry run. Each job is planned on the items as they are now, and the 3-day gap rule is not applied.
- The rules of a real run hold: only subscriptions made after the first real run count, so before it the answer is empty.
  An email a real run claimed is not shown again, also when `IS_EMAIL_ENABLED` was off. To look at emails on an env (set
  `ACTIVATION_EMAIL_TOKEN_SECRET`, without it the preview is a 500): one real run (`EVENT_CALENDAR_EMAIL_DRY_RUN=false`,
  `IS_EMAIL_ENABLED=false`), then back to a dry run, then subscribe and add events: the items stay open. A dry run holds
  nothing, so there the combined email never shows; `held` does.
- Set frequencies (As it happens, Off) on `/settings/email` while real runs are on, before the switch back to a dry run
  (the calendar part shows only then), or with `PUT /v1/notification/settings/:memberUid/calendar-update-emails`.

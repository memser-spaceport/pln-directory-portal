## ADDED Requirements

### Requirement: Results carry only what the header search shows

A result of `GET /v1/global-search/all` SHALL NOT hold the whole document of the search index. Its `source` SHALL hold only what the result row shows and the item itself lacks:

- an event: `eventUrl`;
- a forum thread: `tid`, `cid`, `rootPost` (`timestamp`, author `name` and `image`) and `replies`, only those with a match, each with `pid`, `timestamp` and the author's `name` and `image`;
- a team, a project or a member: no `source`.

The `top` results SHALL follow the same rule. `GET /v1/global-search/autocomplete` is not changed.

#### Scenario: A search finds an event and a member

- **WHEN** a caller searches for a term that matches an event and a member
- **THEN** the event result has a `source` with only `eventUrl`
- **AND** the member result has no `source`, and keeps `name`, `image`, `matches`, `availableToConnect` and `scheduleMeetingCount`

#### Scenario: Two of many replies match

- **GIVEN** a forum thread with 12 replies, 2 of which match
- **WHEN** a caller who can read the forum searches
- **THEN** the thread's `source.replies` has those 2 replies, and their text is in `matches`

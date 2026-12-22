## Why

A host or co-host links to a LabOS member or team only when the typed name equals the directory name of exactly one of them (LAB-3637), or when it was picked from the suggestions (LAB-3655). "Janie Doe" does not link to "Jane Doe", and "Alex Kim" links to nobody when two members have that name. The event form, the partner API and the MCP tool also take an email for each host and co-host, and nothing used it (LAB-3755).

## What Changes

- On save, the email of a new or changed host or co-host row is looked up. It links the row to a member or team when it is the email of exactly one visible record and the typed name fits that record's name. For a member: the same last word, or every word of the shorter name fits the longer one. For a team: a shared word, filler words ("the", "labs") aside.
- A member is found by email only by someone who may look that email up: the global search rule (`member.contacts.read`, and the member shows their email), their own account email, or a directory admin. A partner key finds no member by email. An edit of someone else's event also needs the submitter's right, so it cannot tell them whose address it is.
- A team is found by its `contactMethod` when that is exactly one email. Never by domain, by job emails or by `Member.teamEmail`.
- The result is stored in `privateDetails`, apart from the saved links. Reads use the saved link first, then the name when it is exactly one member or team, then the stored email match. This narrows requirement 3 of the ticket: the email decides only when the name alone gives no single match. Reads never look at an email.
- A dropped or refused match is silent: a caller without the right gets the same answers for a known and an unknown address.
- `HOST` / `CO_HOST` links and going rows use the same order.
- No backfill, no migration. Synced events carry no host email and do not change.

## Capabilities

### Modified Capabilities

- `irl-event-details`: how a host or co-host is matched by email, who may, and what an edit does with the match.
- `irl-event-attendance`: a member host matched by email is linked and going.

## Impact

- `apps/web-api/src/pl-events`: `pl-event-host-match.ts` (`HostMatcher.matchEmails`), `pl-event-write.ts`, `pl-event-write.service.ts`.
- `apps/web-api/src/members/member-visibility.ts`: `SHOWS_EMAIL_MEMBER_WHERE`, now shared with the global search email lookup.
- Request and response shapes do not change; `match` is filled more often. No frontend change.

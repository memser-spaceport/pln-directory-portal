## Why

The team save follows one list of fields for each role (LAB-3818).

## What Changes

- `status`, `tier`, `priority`, `plnFriend` and `airtableRecId` change only with a Directory Admin's save. A lead's save keeps them, without an error.
- Creating a team follows the same list.
- `PUT /v1/teams/:uid` takes only `participantType: "TEAM"`.

Not changed: the other fields a lead saves, the application addresses, the MCP tools.

## Capabilities

### Modified Capabilities

- `team-roles`: TR-7 and TR-8 are new.

## Impact

- `apps/web-api/src/team-roles/team-rights.ts`, `apps/web-api/src/teams`
- No migration. The frontend hides the "friend of PL" switch for everyone but Directory Admins.

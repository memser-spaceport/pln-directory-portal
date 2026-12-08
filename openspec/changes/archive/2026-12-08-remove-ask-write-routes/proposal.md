## Why

Asks are deprecated. The write routes were still live, so a team member could create, edit, or delete a team's asks.

## What Changes

- Remove the ask write routes and the MCP tools that call them.
- Keep `GET /v1/asks/:uid` and ask data on team and project reads.

## Capabilities

### New Capabilities

- `asks`: ask writes are closed. Reads stay.

### Modified Capabilities

- `mcp-scopes`: the directory scope no longer offers team or project ask tools.
- `activation-emails`: a team ask edit no longer stamps `TeamActivity.profileUpdatedAt`.

## Impact

Ask create, update, close, and delete. Team and project ask patch routes. MCP ask tools.

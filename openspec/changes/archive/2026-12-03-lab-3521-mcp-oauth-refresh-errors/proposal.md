## Why

A public MCP client cannot tell an unrecognized client id from an invalid refresh grant. Both cases return HTTP 401 with no OAuth `error` code (LAB-3521).

## What Changes

- An unknown public `client_id` on refresh returns HTTP 401 `{ "error": "invalid_client" }` before the grant is read. That request does not revoke a grant.
- A registered public client with an unknown, expired, or revoked refresh token returns HTTP 400 `{ "error": "invalid_grant" }`. Expiry and reuse still revoke the grant.
- A valid refresh for that client still returns new tokens and still needs no client secret.
- A refresh that omits `client_id` stays HTTP 401 `Invalid refresh_token`.

## Capabilities

### Modified Capabilities

- `mcp-oauth`: distinct refresh errors for a named public client.

## Impact

`POST /oauth/token` responses change only when the body sends `client_id`. Clients that omit `client_id` see the same 401 as before.

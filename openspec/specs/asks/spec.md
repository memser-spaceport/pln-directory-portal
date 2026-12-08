# asks Specification

## Purpose

Asks are deprecated. Existing asks stay readable. No route and no MCP tool creates, updates, closes, or deletes an ask.

## Requirements

### Requirement: Ask writes are closed

The API SHALL NOT expose a route that creates, updates, closes, or deletes an ask. That includes `POST /v1/teams/:teamUid/asks`, `PATCH /v1/asks/:uid`, `PATCH /v1/asks/:uid/close`, `DELETE /v1/asks/:uid`, `PATCH /v1/teams/:uid/ask`, and `PATCH /v1/projects/:uid/ask`. The MCP catalog SHALL NOT offer `create_team_ask`, `update_ask`, `close_ask`, `delete_ask`, or `update_project_ask`.

`GET /v1/asks/:uid` SHALL return one ask. Team and project reads MAY still include their asks.

#### Scenario: A write route is gone

- **WHEN** a client calls one of the removed ask write routes
- **THEN** the API has no such route

#### Scenario: A read stays

- **WHEN** a client calls `GET /v1/asks/:uid` for an existing ask
- **THEN** the API returns that ask

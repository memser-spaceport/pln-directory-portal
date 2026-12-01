## ADDED Requirements

### Requirement: Daily chat limit

A member SHALL send at most 50 C1 messages (`POST /v1/labos-agent/chat`) per UTC calendar day (LAB-3358, `LABOS_AGENT_CHAT_DAILY_LIMIT`). The count SHALL reset at 00:00 UTC. The agent panel and the full agent page SHALL share the one count. A message SHALL count when it passes the 400, 403 and 404 checks; the count SHALL come before the intro state steps, the model call and the stream. `GET /v1/labos-agent/access`, `GET /v1/labos-agent/mentions`, `POST /v1/labos-agent/actions/confirm`, the thread routes and every other route SHALL NOT count. The limit SHALL be a constant in the labos-agent module, with no env var. The global per-IP throttler SHALL NOT change.

The count SHALL live in the shared cache (Redis), so it holds across pods, under `<ENVIRONMENT>:labos-agent:chat-count:` plus `JSON.stringify([memberUid, "<YYYY-MM-DD UTC>"])`. `memberUid` is the live member of the session. Each message SHALL increment the key with Redis `INCR` (atomic, so two pods never let an extra message through) and set its TTL to the seconds until the next 00:00 UTC plus one hour. A cache store without a raw Redis client SHALL fall back to get and set (not atomic). If the cache fails, or does not answer within 1 second, the message SHALL go through and the API SHALL log a warning (fail open).

The 51st and every later message of the day SHALL get HTTP 429 before any stream starts, with the header `Retry-After: <seconds until the next 00:00 UTC>` (at least 1) and the body `{ "statusCode": 429, "code": "RATE_LIMITED", "message": "You've reached today's limit of 50 messages to the agent. It resets at 00:00 UTC.", "limit": 50, "resetAt": "<ISO 8601 UTC of the next 00:00>" }`. `LabosAgentExceptionFilter` sends the body as-is and sets the header.

#### Scenario: The 51st message of the day

- **GIVEN** a member sent 50 C1 messages today (UTC)
- **WHEN** the member sends one more
- **THEN** the response is HTTP 429 with code `RATE_LIMITED`, `limit` 50, `resetAt` the next 00:00 UTC and `Retry-After` the seconds until then
- **AND** no stream starts and no model call runs

#### Scenario: A new UTC day

- **GIVEN** a member reached the limit before 00:00 UTC
- **WHEN** the member sends a message after 00:00 UTC
- **THEN** the message streams, and it is the first of the new day

#### Scenario: Redis is down

- **GIVEN** the cache returns an error or does not answer within 1 second
- **WHEN** a member sends a C1 message
- **THEN** the message streams and the API logs a warning

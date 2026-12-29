# app-cache Specification

## Purpose

What the API does while its app cache (Redis, `CacheModule` and `CacheService`) is away: reads and saves go on without the cache, limits and one-time codes refuse, and a failure is logged once per outage (LAB-3803).

## Requirements

### Requirement: Cache commands fail at once while Redis is away

An app cache command SHALL fail at once while the cache client is not connected to Redis. The client SHALL NOT hold commands until Redis is back. When Redis is back, the cache SHALL work again without a restart.

#### Scenario: Redis is stopped

- **WHEN** Redis is stopped and a request reads, writes or resets the app cache
- **THEN** the cache call fails within milliseconds and nothing waits in a queue

#### Scenario: Redis comes back

- **WHEN** Redis starts again after an outage
- **THEN** the next cache call works, with no restart of the API

### Requirement: Reads and saves go on without the cache

A cached read SHALL answer from the database when the cache fails. A cached member access check SHALL read the database when the cache fails. A save SHALL NOT fail because the cache reset after it failed, and a reset that is not awaited SHALL NOT cause an unhandled rejection. A missed reset MAY leave old answers in the cache until they expire, one day at most.

#### Scenario: Cached list while Redis is stopped

- **WHEN** Redis is stopped and a client opens a cached list such as members
- **THEN** the API answers from the database without waiting for Redis

#### Scenario: Save while Redis is stopped

- **WHEN** Redis is stopped and a member, team or event is saved
- **THEN** the save succeeds, the web app's tags are still dropped, and the failed reset is logged

### Requirement: Auth client token without the cache

When the cached auth service client token cannot be read, the API SHALL get a new token from the auth service for that call. A failed write of the token SHALL NOT fail the call or cause an unhandled rejection. The token SHALL NOT be logged.

#### Scenario: Code check while Redis is stopped

- **WHEN** Redis is stopped and a member checks a sign-in code
- **THEN** the API gets a new client token and the check goes on

### Requirement: Limits and one-time codes refuse without the cache

Send limits, one-time codes, sign-in tickets and MCP limits other than reads SHALL refuse when the cache fails. A cache error SHALL NOT read as "not found": a code resend whose token cannot be read SHALL be refused, not sent without the send limit.

#### Scenario: Code send and resend while Redis is stopped

- **WHEN** Redis is stopped and a member asks to send or resend a sign-in code
- **THEN** the request fails with an error and no code is sent

#### Scenario: MCP write while Redis is stopped

- **WHEN** Redis is stopped and an MCP write is limited
- **THEN** the call is refused as unavailable

### Requirement: One log line per cache outage

A caller that goes on without the cache SHALL log one line when its cache calls start to fail and one when they work again, with the number of failed calls. A line SHALL have named fields of the error only, never the arguments of the command.

#### Scenario: Many failed calls

- **WHEN** 30 cache resets fail in one outage and then one works
- **THEN** the log has one warning line and one line that says 30 calls failed

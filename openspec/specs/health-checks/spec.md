# health-checks Specification

## Purpose

The health routes of the web API: which one says that the process answers, and which one says that the database answers too.

## Requirements

### Requirement: Liveness route

`GET /health/live` SHALL answer 200 with the constant body `{ "status": "ok" }` while the process can answer HTTP. It SHALL NOT read the database, the cache or any other service. It SHALL need no sign-in, SHALL NOT be subject to the app-wide request limit, SHALL send `Cache-Control: no-store`, and SHALL write no log line.

#### Scenario: Database hangs

- **GIVEN** the database does not answer
- **WHEN** a client requests `GET /health/live`
- **THEN** the answer is 200 with `{ "status": "ok" }`, and the database is not asked

#### Scenario: Many probes

- **WHEN** one client requests `GET /health/live` faster than the app-wide limit
- **THEN** every answer is 200

### Requirement: Database health route

`GET /health` SHALL ask the database on every request, with no cached answer. It SHALL answer 200 when the database answers and 503 when the database check fails.

#### Scenario: Database is lost

- **GIVEN** the database check fails
- **WHEN** a client requests `GET /health`
- **THEN** the answer is 503

# job-board-unreadable-boards Specification

## Purpose

Tells directory admins which portfolio teams' job boards the crawler hasn't read successfully for four weeks (LAB-3414). The crawler retries a failed board, then searches for a new one, and closes roles not seen for 28 days; this list is where an admin fixes what the automation couldn't.

## Requirements

### Requirement: Admin list of unreadable job boards

`GET /v1/admin/job-boards/unreadable` SHALL be admin-only (`AdminAuthGuard`). It SHALL list teams that have the "PL Portfolio" affiliation, don't have the "Discontinued" industry tag, and whose `TeamJobEnrichment.lastSuccessfulRefreshAt` is older than `days` (default 28, 1–365), oldest first. A team with no successful read on record SHALL NOT be listed. Each item SHALL carry the team (uid, name, logo), `careersPageUrl`, `lastSuccessfulRefreshAt`, `lastEnrichmentDate`, the discrepancy flag and details without the crawler's retry marker, the open role count, and the number of roles closed since the last successful read. Bad query values SHALL give 422.

#### Scenario: Before and at four weeks

- **GIVEN** a portfolio team whose last successful read was 27 days ago
- **THEN** it is not listed
- **GIVEN** one whose last successful read was more than 28 days ago
- **THEN** it is listed

#### Scenario: A successful read removes the team

- **WHEN** a later run reads the team's board successfully
- **THEN** `lastSuccessfulRefreshAt` moves to that run and the team leaves the list; a failed run doesn't change it

### Requirement: Back-office page

The back office SHALL show the list at `/teams/unreadable-boards`, linked from the Teams menu for directory admins only. Non-admins SHALL be redirected to `/access-denied`.

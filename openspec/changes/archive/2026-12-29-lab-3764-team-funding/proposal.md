## Why

Team pages and later UI need verified public fundraising and fund-investment records. Those facts are not stored today (LAB-3764).

## What Changes

- Add `TeamFundingRound`, `FundInvestment`, and `TeamFundingEnrichment`.
- Add `GET /v1/teams/:uid/funding` and `GET /v1/teams/:uid/investments`.
- Add a daily team-funding enrichment job, off by default, and `POST /v1/service/team-funding/run`.

Not changed: frontend, teams-search filters, Investment Focus, Demo Day, Affinity, Investor DB, and warehouse funding tables.

## Capabilities

### New Capabilities

- `team-funding`: public fundraising rounds, fund investments, enrichment, and read APIs.

## Impact

- `apps/web-api/prisma/schema.prisma`
- `apps/web-api/src/team-funding/`
- `libs/contracts`

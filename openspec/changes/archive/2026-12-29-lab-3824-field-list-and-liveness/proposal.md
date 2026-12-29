## Why

The API built the list of fields a client may filter, sort and select by from its response schema again on every read, although the schema never changes. The liveness probe has no route that leaves the database out: a slow database can restart a healthy pod (LAB-3824).

## What Changes

- The field list is built once per schema. Each caller gets its own copy of the top level; the nested part is shared and frozen.
- New route `GET /health/live` with a constant answer.

Not changed: `/health`, which fields a client can use, and the probes themselves, which are set in the Helm chart of another repository.

## Capabilities

### New Capabilities

- `health-checks`: the two health routes.

## Impact

- `apps/web-api/src/utils/prisma-queryable-fields-from-zod.ts`, `apps/web-api/src/health/`
- `apps/web-api/docs/DEPLOYMENT-GUIDE.md`

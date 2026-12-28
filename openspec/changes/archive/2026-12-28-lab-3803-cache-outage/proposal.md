## Why

While the API could not reach Redis, every request that used the app cache waited until Redis was back: the client held commands in an offline queue with no size limit. Cached pages, saves that reset the cache, sign-in codes and MCP limits all waited (LAB-3803).

## What Changes

- An app cache command fails at once while Redis is not connected.
- A cached read answers from the database when the cache fails; a save does not fail because the cache reset after it failed.
- The auth service client token is fetched again when the cache fails.
- Limits, one-time codes and sign-in tickets keep refusing when the cache fails.
- A cache failure is logged once per outage, with named error fields only.

## Capabilities

### New Capabilities

- `app-cache`: what the API does while the app cache (Redis) is away.

## Impact

- `apps/web-api/src/shared/redis-error-log.ts`
- `apps/web-api/src/utils/cache/cache.service.ts`
- `apps/web-api/src/utils/forest-admin/reset-cache-after-cud.ts`
- `apps/web-api/src/auth/auth-client-token-cache.ts`, `auth/auth.service.ts`, `otp/email-otp.service.ts`
- `apps/web-api/src/access-control-v2/services/access-control-v2.service.ts`

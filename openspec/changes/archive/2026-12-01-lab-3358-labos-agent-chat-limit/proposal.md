## Why

The LabOS agent had no per-member limit, only the global per-IP throttler. Every C1 message is a model call, so one member could run up any cost (LAB-3358). Decision (Dec 1, 2026, from Vova's proposal in #labos-team): keep a chat limit that resets daily, 50 messages per signed-in member. The agent chat needs sign-in, so the guest value does not apply. This replaces the ticket's first numbers (20 per 10 minutes, 150 per day): there is no 10-minute window.

## What Changes

- C1 counts each accepted message per live member and UTC day in Redis (atomic `INCR`, TTL past the next 00:00 UTC).
- The 51st message of the day gets HTTP 429 `RATE_LIMITED` with `limit`, `resetAt` and a `Retry-After` header, before any stream or model call.
- A cache error or a slow cache (1 second) lets the message through with a warning (fail open).
- Other agent routes do not count. The global throttler does not change. No env var.

## Capabilities

### Modified Capabilities

- `labos-agent`: a daily chat limit on C1.

## Impact

- `apps/web-api/src/labos-agent/labos-agent-chat-limit.ts` (new), `labos-agent.service.ts`, `labos-agent.module.ts`, `labos-agent-exception.filter.ts` (`Retry-After`), `labos-agent-key-prefix.ts` (the key prefix, moved out of `labos-agent-proposals.ts` so the filter does not load the `ai` package).
- `libs/contracts/src/schema/labos-agent.ts`: `RATE_LIMITED` and `LabosAgentRateLimitedError`.
- `apps/web-api/src/utils/cache/redis-reply.util.ts`: the Redis reply helper, moved from `mcp/mcp-limit.service.ts` and shared.
- No schema change, no migration.

## Why

A visitor can't reach a member who has no office-hours link except through an intro. LAB-3400 lets a visitor ask such a member for time directly, so more members find and use office hours.

## What Changes

- New `POST /v1/time-requests` (`UserTokenValidation`): body `{ targetMemberUid, message }`, 201 `{ uid }`; 400 bad body or self-request, 403 without `oh.demand.write`, 404 missing or inactive target, 409 target has an office-hours link.
- Each request stores one `TimeRequest` row, sends the target one email (Reply-To the requester) and one in-app notification (`OFFICE_HOURS_REQUEST`).
- It creates no intro request, no booking, and does not change `scheduleMeetingCount`.

## Capabilities

### New Capabilities

- `time-requests`: accepting a time request and notifying the target member.

## Impact

- `apps/web-api/src/time-requests/` (new module), `libs/contracts/src/schema/time-request.ts`.
- Migration `20261127120000_add_time_request`: `TimeRequest` table, `OFFICE_HOURS_REQUEST` in `PushNotificationCategory`.

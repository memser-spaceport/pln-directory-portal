# One request marks a list of notifications as read (LAB-3834)

## Why

The web app marks every unread notification that links to the open page, with one request each. A member who was away for months sends more requests in a second than the API takes, and the rest stay unread.

## What Changes

- New route `POST /v1/push-notifications/read` with `{ uids }`, 1 to 200.
- `notification:update` has a second form, `{ ids, status: 'read' }`.

## Impact

- Specs: `push-notification-reads` (new).
- No migration. The route for one notification stays. The backend goes to production before the frontend that uses the new route.

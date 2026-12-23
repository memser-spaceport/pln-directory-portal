## Why

QA cannot see a calendar email (LAB-3751) on a feature env: emails are off there, the preview file stays inside the container, and a weekly email needs a Monday.

## What Changes

- `POST /v1/service/calendar-emails/preview` renders the emails that 1 to 20 members would get now, or at a given time.
- It uses the plans and the rendering of a real run, and only reads.
- It is off by default, and is never turned on on prod.

## Capabilities

### Modified Capabilities

- `event-calendars`: a preview route for QA.

## Impact

- One new env variable, `EVENT_CALENDAR_EMAIL_PREVIEW_ENABLED`. No migration. No change to what a real run sends.

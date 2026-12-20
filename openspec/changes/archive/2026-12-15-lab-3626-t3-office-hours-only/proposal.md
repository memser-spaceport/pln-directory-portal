## Why

Product decided on 2026-12-15 (LAB-3626, Goal LAB-3624) that the T3 "Viewed a member" version without Office Hours ("View {first name}'s profile") is not needed. T3 is about booking the viewed member's Office Hours, so it goes only when that is possible.

## What Changes

- Two new T3 checks, after `already-sent` and before `not-picked`: `no-office-hours` (the viewed member's `officeHours` is blank) and `cannot-book` (the viewer lacks the effective `oh.demand.read`; a failed lookup counts as no). The permission is looked up at most once per viewer and run.
- A viewer whose last viewed member fails these checks gets T3 about the next eligible member they viewed in the window, in the same run. Still one T3 per viewer and run.
- The email has one version: "Book office hours", the Office Hours preheader, sentence and card line. The profile version is gone.
- The run response's `action` is always `book-office-hours` (the `view-profile` value is removed from the enum); PostHog `action` is always `book-office-hours`.
- `renderOnly` returns no email for a pair without bookable Office Hours, whatever its status.

## Capabilities

### Modified Capabilities

- `activation-emails`: the T3 requirement and the tracked properties of T3.

## Impact

- Service route `POST v1/service/activation-emails/viewed-member/run`: two new statuses; `action` no longer has `view-profile`.
- Fewer T3 sends: only to viewers who can book, about members with Office Hours.
- No migration or env change.

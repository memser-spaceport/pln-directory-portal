## Why

Approved members need to submit a role, and a Directory Admin needs to approve or reject it, without putting a pending row on the public board.

## What Changes

- Add `JobOpeningSubmission` and `JobOpening.inactiveAt` / `restoredAt`.
- Add submit, list, review, edit, and hide endpoints.
- Keep a hidden role hidden across crawler ingest.
- Mark a form role with `isManual` and no source link.

## Capabilities

### New Capabilities

- `job-submissions`: submit, list, review, edit, and hide a role.

### Modified Capabilities

- `job-openings-ingest`: the crawler update does not write `inactiveAt` or `restoredAt`.

## Impact

`POST` and `GET /v1/job-openings/submissions`, review and edit on the same submission, and `PATCH /v1/job-openings/:uid/inactive`. Public job reads exclude `inactiveAt`.

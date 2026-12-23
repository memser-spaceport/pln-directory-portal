## Why

Before LAB-3782 a good CV could end as `NOTHING_FOUND` or `FAILED`: a missing list of jobs read as no jobs, and two short API errors failed an import. Those stored CVs stay so until the member uploads the file again (LAB-3784).

## What Changes

- `POST /v1/admin/cv-imports/reparse`, for Directory Admins: a dry run, or the re-read of one small batch.
- `MemberCvImport.reparsedAt`, a new nullable column: the claim, so that no CV is read twice.
- Nothing is applied to a profile.

## Impact

- Specs: `member-cv-import` (CV-10 to CV-15 new)
- Code: `apps/web-api/src/member-cv-imports`, one additive migration
- The web app shows a review only right after an upload, so a member sees nothing new after a re-read

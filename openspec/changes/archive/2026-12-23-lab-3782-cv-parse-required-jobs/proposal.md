## Why

Normal CVs with a clear list of jobs were stored as `NOTHING_FOUND`, with no error and no log (LAB-3782). Every field of the model schema had a default, so the schema the model gets had no `required` list, and an answer without the jobs was read as a CV without jobs.

## What Changes

- Every field of the model schema is required, and nullable where the CV may not have the value.
- A readable CV that gives no jobs is read once more, with at most 2 model calls per import.
- Each read logs one line with counts and no text of the CV.

The stored payload and the API do not change.

## Impact

- Specs: `member-cv-import` (new)
- Code: `apps/web-api/src/member-cv-imports`

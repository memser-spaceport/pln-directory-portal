## Why

On dev, 3 of the first 4 imports got a 503 from the model API on their first call. An import had 2 calls in total, and an API error used one of them, so two short errors in a row failed a good CV (LAB-3782).

## What Changes

- An API error that may pass gets up to 3 tries per read, with waits of 2 and 5 seconds. It does not use up the second read.
- At most 4 model calls per import, and no call starts later than 40 seconds after the start of the parse.
- A model call is stopped after 30 seconds, and counts as such an error.
- The log line of a call says which kind it is.

The stored payload and the API do not change.

## Impact

- Specs: `member-cv-import` (CV-2, CV-4 and CV-5 changed, CV-7 to CV-9 new)
- Code: `apps/web-api/src/member-cv-imports`

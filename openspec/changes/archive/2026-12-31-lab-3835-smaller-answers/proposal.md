# Smaller API answers (LAB-3835)

## Why

Header search shows its results late. Its answer holds the whole index document of each result, and the API sends every answer unpacked.

## What Changes

- `GET /v1/global-search/all`: `source` holds only what a result row shows. Teams, projects and members have none.
- JSON answers of 32 KB or more are sent with gzip. Streams, files and answers that can hold a secret are not.

## Impact

- Specs: `global-search`, `response-compression` (new).
- No migration, no new dependency, no new env variable. The live frontend and open tabs read no dropped field.

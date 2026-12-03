## 1. Matching

- [x] 1.1 `countJobTextMatches` and `jobTokensMatch` in `job-openings-for-you-match.ts`, For You unchanged.
- [x] 1.2 `J3_GENERIC_TITLE_STEMS`; `signalTitleTokens` with the generic-only fallback.
- [x] 1.3 Category gate, title score, order by score / newest / uid in `matchNewRoles`.
- [x] 1.4 `boardCategories` keeps only signal categories; the runner passes them to the email.

## 2. Checks

- [x] 2.1 Specs for the env cases (GTM vs engineering, "Product Engineer" vs "Staff Scientist", ranking, generic words, link subset, no-category signals); mutation check of each rule.
- [x] 2.2 Touched specs and `tsc` on `apps/web-api/tsconfig.build.json`.
- [x] 2.3 Main spec `openspec/specs/activation-emails` updated; this change archived.

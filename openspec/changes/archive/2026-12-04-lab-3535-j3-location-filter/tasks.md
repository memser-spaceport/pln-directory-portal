## 1. Matching

- [x] 1.1 `new-roles-email.logic.ts`: `locationKey`, `isRemoteLocation`, `roleLocations`, `signalLocationFilter`, `applyLocationFilter`, `boardLocations`.
- [x] 1.2 Constants `J3_REMOTE_LOCATION_WORDS` and `J3_MIN_LOCATED_SIGNAL_ROLES`.

## 2. Run, email and contract

- [x] 2.1 `NewRolesEmailRunner`: signal role `location`, the filter before {N} and the cards, `locationFilter` in `renderOnly`, `locationFilterApplied` in `trackProperties`.
- [x] 2.2 `j3Links`: `location` on "See all new roles" when the filter is on.
- [x] 2.3 Contract: optional `locationFilter` per member.

## 3. Checks

- [x] 3.1 Logic and runner specs for AC3, AC4, AC5, unknown locations, intersection, normalization, remote entries and the report; mutation check of each rule.
- [x] 3.2 `tsc` on `apps/web-api/tsconfig.build.json`; J3 and activation-email specs.
- [x] 3.3 Archive this change into `openspec/specs/activation-emails`.

## 1. Read

- [x] 1.1 Contract: response schema and the flag key constant
- [x] 1.2 `CandidatePoolService.announcement` and `GET v1/candidate-pool/announcement`
- [x] 1.3 Launch switch `CANDIDATES_LAUNCH_MODAL_ENABLED` (`isCandidatesLaunchModalEnabled`), checked first in `announcement`, with `.env.example` and AGENTS.md

## 2. Tests

- [x] 2.1 Specs for each case, and a mutation check of each condition
- [x] 2.2 Switch cases (unset, empty, `false`, `True`, `true` with spaces around it, `1`), no database call while off, the email run independent of it, and a mutation check of each

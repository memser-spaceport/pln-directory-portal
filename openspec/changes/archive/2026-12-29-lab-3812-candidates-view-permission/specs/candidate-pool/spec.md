## MODIFIED Requirements

### Requirement: CP-1. Who can open the pool

`GET /v1/candidate-pool/access` SHALL return `canAccess: true` for a Directory Admin, a current PL Portfolio team lead who meets the member rule, or a member with `candidates.view` who meets the same member rule. A founder or recruiting title SHALL NOT open the pool. `candidates.view` SHALL be granted through `directory_admin_pl_internal` and the seven founder policies.

### Requirement: CP-4. CV access

A member who can open the pool by a lead role or by `candidates.view` SHALL read a pool Job Aspirant CV.

### Requirement: CP-5. The launch announcement audience

The Candidates launch email and in-app modal SHALL go to current PL Portfolio team leads who meet the member rule and are not Job Aspirants. A founder or recruiting title SHALL NOT put a member in the audience. `candidates.view` SHALL NOT put a member in the audience.

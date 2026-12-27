## MODIFIED Requirements

### Requirement: CP-1. Who can open the pool

`GET /v1/candidate-pool/access` SHALL return `canAccess: true` for a Directory Admin, a current PL Portfolio team lead who meets the member rule, or a member with `canViewCandidates` true who meets the same member rule. A founder or recruiting title SHALL NOT open the pool. Only a Directory Admin SHALL set the flag.

### Requirement: CP-4. CV access

A member who can open the pool by a lead role or by the admin Candidates flag SHALL read a pool Job Aspirant CV.

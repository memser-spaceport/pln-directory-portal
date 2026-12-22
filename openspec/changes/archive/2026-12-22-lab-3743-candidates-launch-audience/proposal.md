## Why

The Candidates announcement must not go to Job Aspirants, also when they lead a team, and its dry run has to show recruiting people and say why each listed person gets nothing (LAB-3743, Goal LAB-3725).

## What Changes

- A member with the Job Aspirant policy gets neither the launch email nor the modal. One gate decides it for both.
- Titles with "recruit", "hiring" or "talent" are listed with the reason `recruiter`, as "founder" titles already were.
- The run response: `founderOnly` (per person and total) is gone. The skip reasons `title-only`, `job-aspirant` and `left-audience` replace `not-lead`; `skipped` counts them.
- Not changed: a title alone gets no email and no modal, and who can open the Candidates page. LAB-3743 asks for both; they wait on a product decision. Which reasons send is one constant, `SENDING_REASONS`.

## Capabilities

### Modified Capabilities

- `candidate-pool`: the audience (CP-5, CP-6, CP-9) and the run response (CP-7).

## Impact

- `candidate-pool/candidates-launch-audience.ts` and its service, `candidates-launch-email/` runner, `libs/contracts/src/schema/candidates-launch-email.ts`. No schema or env change. Nothing reads the run response in production yet.

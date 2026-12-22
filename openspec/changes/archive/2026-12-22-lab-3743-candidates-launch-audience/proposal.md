## Why

Founders and recruiters of PL Portfolio teams hire too, but only people with the team lead mark got the Candidates announcement and could open the Candidates page. Job Aspirants must not get the announcement, also when they lead a team (LAB-3743, Goal LAB-3725).

## What Changes

- A role title with "founder", "recruit", "hiring" or "talent" on a live PL Portfolio team is enough for the launch email, the modal and the Candidates page (list, reach out, CV), like the lead mark. One role rule, `candidatesRoleWhere`, serves all of them.
- A member with the Job Aspirant policy gets neither the email nor the modal. A title does not open the page for them, nor for a member who is not approved. A lead keeps the access they had, a Job Aspirant lead and a lead of a deleted team included.
- The run response: `founderOnly` is gone, `reasons` counts the audience by reason, and the skip reasons `job-aspirant` and `left-audience` replace `not-lead`.
- The email's sentence for no open roles says "you are on a team in the PL Portfolio", and a reach-out from a sender with no name says "A LabOS member": neither calls the person a lead.

## Capabilities

### Modified Capabilities

- `candidate-pool`: page access (CP-1 to CP-4), the audience (CP-5, CP-6, CP-9) and the run response (CP-7).
- `activation-emails`: the launch email's reason sentence and the teams it counts.

## Impact

- `candidate-pool/`, `candidates-launch-email/` and their two contract files. No schema, env or dependency change. `leadTeams` keeps its name, so the deployed frontend works with either release order.

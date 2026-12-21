## Why

The Job Board has a new Candidates page (LAB-3604). At launch the leads and founders of the selected teams get one email that tells them about it (LAB-3728, Goal LAB-3725). The in-app modal (LAB-3729) goes to the same people, so the audience rule is one function both use.

## What Changes

- The launch audience: approved people with a current role on a selected team that has the team lead mark or "founder" in its title. The selected teams are the PL Portfolio teams until the product owner answers which teams (LAB-3725 Q1); that is one line in `candidate-pool/candidates-launch-audience.ts`.
- New activation email kind `candidates-launch`: once per member, ever; not held back by the 7-day gap, but it counts for the gap of the other kinds; no `LABOS_EMAIL` copy.
- `POST v1/service/candidates-launch-email/run`: a one-time run started by hand, a dry run by default, with a test list. The list marks the people only a "founder" title brings in (`founderOnly`): members type their own title, so an admin sets the lead mark on the real founders before the real run.
- The shared email shell can show another picture on a phone (`phoneSwap`, opt-in). Every other email's HTML stays the same.
- Who can open the Candidates page does not change (CP-1).

## Capabilities

### Modified Capabilities

- `candidate-pool`: the launch announcement's audience and run.
- `activation-emails`: the Candidates launch email, its once-ever rule and the gap exception.

## Impact

- New: `candidates-launch-email/`, `candidate-pool/candidates-launch-audience*.ts`, `libs/contracts/src/schema/candidates-launch-email.ts`. Changed: `activation-emails` (kind, `GAP_EXEMPT_KINDS`, `phoneSwap`, no email address in its error logs), `job-match/emails/email-layout.ts` (`phoneSwap`, `swapOnPhone`). No schema or env change.
- Needs the frontend release with `public/images/email/email-candidates-preview@3x.png` and `email-candidates-preview-mobile@3x.png` before the real run.

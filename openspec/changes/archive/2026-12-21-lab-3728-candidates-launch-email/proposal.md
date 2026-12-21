## Why

The Job Board has a new Candidates page (LAB-3604). At launch the team leads of the selected teams get one email that tells them about it (LAB-3728, Goal LAB-3725). The in-app modal (LAB-3729) goes to the same people, so the audience rule is one function both use.

## What Changes

- The launch audience: approved people (access level not `Rejected`) with a current role on a selected team that has the team lead mark. Only they get the email and the modal. A "founder" title alone is listed by the dry run, not sent to. The selected teams are the PL Portfolio teams that are not deleted (status not `INACTIVE`; the user decided this) until the product owner answers which teams (LAB-3725 Q1); that is one rule in `candidate-pool/candidates-launch-audience.ts`.
- New activation email kind `candidates-launch`: once per member, ever; not held back by the 7-day gap, but it counts for the gap of the other kinds; no `LABOS_EMAIL` copy.
- `POST v1/service/candidates-launch-email/run`: a one-time run started by hand, a dry run by default. A real run names its scope: `memberUids` (a test list) or `allMembers: true`, else 400. The list marks the people only a "founder" title brings in (`founderOnly`, skipped as `not-lead`, also when named in `memberUids`): members type their own title, so an admin sets the lead mark on the real founders before the real run.
- The shared email shell can show another picture on a phone (`phoneSwap`, opt-in). Every other email's HTML stays the same.
- The launch email is sent with no SDK retries. When SES may have sent it (5xx, timeout, lost connection) the send record is kept and the recipient is `failed` / `send-unconfirmed`, so nobody gets it twice; a person checks SES before deleting that row. Other failures release it. Other kinds are unchanged.
- Who can open the Candidates page does not change (CP-1).

## Capabilities

### Modified Capabilities

- `candidate-pool`: the launch announcement's audience and run.
- `activation-emails`: the Candidates launch email, its once-ever rule and the gap exception.

## Impact

- New: `candidates-launch-email/`, `candidate-pool/candidates-launch-audience*.ts`, `libs/contracts/src/schema/candidates-launch-email.ts`. Changed: `activation-emails` (kind, `GAP_EXEMPT_KINDS`, `phoneSwap`, no email address in its error logs), `job-match/emails/email-layout.ts` (`phoneSwap`, `swapOnPhone`). No schema or env change.
- Needs the frontend release with `public/images/email/email-candidates-preview@3x.png` and `email-candidates-preview-mobile@3x.png` before the real run. The Candidates launch modal (LAB-3729) is turned on with `CANDIDATES_LAUNCH_MODAL_ENABLED=true` at launch, together with the real run.

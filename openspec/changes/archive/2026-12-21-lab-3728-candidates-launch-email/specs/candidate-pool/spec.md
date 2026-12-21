## ADDED Requirements

### Requirement: CP-5. The launch announcement audience

The Candidates launch email (LAB-3728) and in-app modal (LAB-3729) SHALL use one audience rule: a member who is not deleted, not a service account, whose approval is `APPROVED` or `VERIFIED`, and who has a current role on a selected team with `teamLead` true or a role title that contains "founder" in any letter case. The selected teams SHALL be the PL Portfolio teams, set in one place. Reasons that only stop an email (no address, opted out, already sent) SHALL NOT be part of the rule.

#### Scenario: A lead or a founder

- **GIVEN** approved members of a PL Portfolio team: a lead with no role title, and members titled "Co-Founder", "cofounder" and "FOUNDER" with no lead mark
- **WHEN** the audience is read
- **THEN** all of them are in it, each once, also with roles on several selected teams

#### Scenario: Not in the audience

- **GIVEN** a PL Portfolio member with no lead mark and the title "Founding Engineer", one whose founder role has ended, a founder of a team outside the Portfolio, a pending founder, a founder with no approval row and a service account
- **WHEN** the audience is read
- **THEN** none of them is in it

#### Scenario: An opted-out lead

- **GIVEN** a lead of a PL Portfolio team who turned activation emails off
- **WHEN** the audience is read
- **THEN** the lead is in it: no email, but the modal can show

### Requirement: CP-6. A founder-only match is not verified

Members can type their own role title, so a title with "founder" SHALL be treated as unverified. The run SHALL mark each person who has no current role with the lead mark on a selected team (`founderOnly: true`), list them first, and give their total. Before the real run an admin SHALL check them and set the team lead mark on the real founders. The announcement SHALL NOT change who can open the Candidates page (CP-1): a founder without the lead mark cannot open it.

#### Scenario: Founder without the lead mark

- **GIVEN** a member titled "Founder" on a PL Portfolio team, with no lead mark there and an ended lead role on another PL Portfolio team
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is true and `teams` names the team, the title as typed and the reason `founder`

#### Scenario: The admin sets the mark

- **GIVEN** that member after an admin set the lead mark on the role
- **WHEN** the dry run runs again
- **THEN** `founderOnly` is false and the total is one lower

#### Scenario: Founder of one team, lead of another

- **GIVEN** a member titled "Founder" on one PL Portfolio team and the current lead of another
- **WHEN** the dry run lists them
- **THEN** `founderOnly` is false

### Requirement: CP-7. The launch email run

`POST v1/service/candidates-launch-email/run` (service auth) SHALL run the launch email for the audience, or for 1 to 200 given `memberUids` that are in it, and report the others in `notInAudience`. Only `dryRun: false` SHALL send. The response SHALL give the mode, the audience count, `founderOnly`, `wouldSend`, `sent`, `skipped` by reason, `failed` and every recipient, skipped ones too, with no email address. A bad body or an unknown key SHALL get 400.

#### Scenario: Dry run by default

- **WHEN** the route is called with an empty body
- **THEN** the response has mode `dry-run` and the list with the skips a real run would apply, and nothing is sent or recorded

#### Scenario: Sending is off on the environment

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is not `false`
- **WHEN** the route is called with `dryRun: false`
- **THEN** the mode is `env-dry-run` and nothing is sent or recorded; with `IS_EMAIL_ENABLED` off instead, the mode is `preview`

#### Scenario: One recipient fails

- **GIVEN** SES rejects the email to the second of three recipients
- **WHEN** the real run goes
- **THEN** the other two get it, the second is `failed`, and the next run sends only to the second

#### Scenario: A long run

- **WHEN** a run goes on after the HTTP request ended
- **THEN** the log has each recipient's result as it happened and a summary line with the `founderOnly` total, without email addresses

#### Scenario: A misspelled key

- **WHEN** the route gets `{ "dryRun": false, "memberUid": ["m1"] }`
- **THEN** it answers 400 and sends nothing

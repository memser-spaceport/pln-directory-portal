## ADDED Requirements

### Requirement: Candidates launch, the email

The Candidates launch email (LAB-3728, kind `candidates-launch`) SHALL have the subject "Find candidates for your roles" and, centred: a picture of the Candidates page, "Hi <first name>,", one paragraph and the button "Browse candidates". The picture and the button SHALL link to `/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email`, the values the frontend reads, with no role filter. It SHALL have no came-back check and no profile-update pause.

It SHALL be sent with no SDK retries (`maxRetries: 0`), because a retry after a lost answer could send it twice. When SES may have sent it (a 2xx or 3xx whose body was late or unreadable, a 5xx, a timeout or a lost connection after the request went), the send row SHALL be kept and the result SHALL be `failed` with reason `send-unconfirmed`; the run response counts these in `sendUnconfirmed`. A person SHALL check SES (the recipient's mail log) before deleting that member's `ActivationEmailSend` row to let a later run send again. Every other failure (a 4xx such as throttling, no connection, a connect timeout, a refused TLS certificate, no credentials) SHALL release the row as for the other kinds. A socket error once connected SHALL keep the row, whatever code the SDK gives it: a missed email is better than two. An error with no request behind it (no region, bad parameters, a mail that could not be built) SHALL release the row. Reading an SES error for the log SHALL never throw, whatever it holds (an empty or HTML 4xx or 5xx body gives no message), so the row is always released or kept. Only this email behaves so; every other kind still releases its row on a 5xx and uses the SDK default retries.

#### Scenario: A member who was here today

- **GIVEN** a member of the audience who visited LabOS and edited their profile today
- **WHEN** the launch email is sent for them
- **THEN** it is sent

### Requirement: Candidates launch, the picture on a phone

The email SHALL show `email-candidates-preview@3x.png` (520x196), and under 640px `email-candidates-preview-mobile@3x.png` (327x196) in its place. A mail app without media queries SHALL show only the first one. The CSS for it SHALL be in this email only (`emailShell`'s `phoneSwap`).

#### Scenario: Another email on the shared layout

- **WHEN** any other email is rendered
- **THEN** its HTML has no phone swap CSS

## MODIFIED Requirements

### Requirement: Seven-day gap between activation emails, and a repeat window per email

A member SHALL get no activation email, of any kind (F1, J3, M1, "Update your team", T2, T3 and any later one, except the Candidates launch), when an activation email was sent to them on today's UTC date or on one of the 6 UTC dates before it (`ACTIVATION_EMAIL_GAP_DAYS`, LAB-3566). The gap SHALL be counted in UTC dates, not as 7 x 24 hours: the weekly runs start at 09:00 UTC and each send is recorded a few seconds or minutes later, so a rolling 7 x 24 hours would block the next week's run and move every weekly email to every other week. On top of the gap, each email SHALL have its own repeat window: F1 for the same member and the same team only after 14 days (`F1_REPEAT_DAYS`, counted from `sentAt`; a send about another team SHALL NOT block it); "Update your team" (LAB-3606) for the same member, whatever the team, only when none went out on today's UTC date or the 13 UTC dates before it (`TEAM_UPDATE_REPEAT_DAYS`); J3 (`J3_REPEAT_DAYS`) and M1 (`M1_REPEAT_DAYS`, equal to the M1 viewers window, so each M1 covers new views) for the same member only when no email of that kind went out on today's UTC date or the 29 UTC dates before it. T2 (LAB-3625) SHALL go to the same member about the same team only once, ever (`teamUid` on the send row); a T2 about another team SHALL NOT block it. T3 (LAB-3626) SHALL go to the same member about the same viewed member only once, ever (`aboutMemberUid` on the send row); a T3 about another member SHALL NOT block it, and a T3 with no viewed member is blocked by any earlier T3. T2 and T3 together SHALL go to a member at most once in 30 UTC dates (`TEAM_MEMBER_FALLBACK_REPEAT_DAYS`, LAB-3624): neither when a T2 or a T3, about anything, went out to them on today's UTC date or the 29 UTC dates before it. Without it the 7-day gap alone would let a member who browses every week get T2 or T3 every Thursday or Friday, and F1, "Update your team", J3 and M1 would never reach them. Other kinds SHALL NOT count toward it, and it SHALL NOT block them. The Candidates launch (LAB-3728, a one-time run) SHALL go to a member only once, ever, whatever the gap (`GAP_EXEMPT_KINDS`); its send SHALL count for the gap of every other kind. There SHALL be no 90-day cap across kinds. An email skipped by the gap or its repeat window SHALL return skipped with reason `cap`, and the next weekly run SHALL send it when the member still qualifies. Which email goes first when several are due is left to the cron days (F1 Monday, J3 Tuesday, M1 Wednesday, T2 Thursday, T3 Friday, 09:00 UTC). Each sent email SHALL be recorded as an `ActivationEmailSend` row (`memberUid`, `kind`, optional `teamUid`, optional `aboutMemberUid` (the viewed member of a T3), `sentAt`). The check and the record SHALL happen in one transaction under a per-member lock, before SES is called, so two senders cannot both send. If SES fails, the row SHALL be deleted, except for the Candidates launch when SES may have sent the email (below).

#### Scenario: F1 yesterday, M1 today

- **GIVEN** a member got F1 yesterday
- **WHEN** M1 is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: M1 yesterday, F1 today

- **GIVEN** a member got M1 yesterday
- **WHEN** F1 is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: Next week's run

- **GIVEN** a member got F1 on Monday at 09:00:40 UTC, and M1 was skipped with `cap` on Wednesday
- **WHEN** the runs of the next week start at 09:00:00 UTC
- **THEN** F1 about another team goes out on Monday, and M1, skipped again on Wednesday by that F1, goes out the Wednesday after

#### Scenario: Seven days minus one minute

- **GIVEN** a member's last activation email went out 7 days minus 1 minute ago, 7 UTC dates before today
- **WHEN** an activation email is sent for that member
- **THEN** it is sent

#### Scenario: Six days and 23 hours over midnight

- **GIVEN** a member's last activation email went out at 00:30 UTC 6 UTC dates ago
- **WHEN** an activation email is sent for that member at 23:30 UTC today
- **THEN** it is skipped with reason `cap`

#### Scenario: Opted out before the next run

- **GIVEN** M1 was skipped with `cap` this week, and the member turns activation emails off
- **WHEN** M1 runs next week
- **THEN** it is skipped with reason `opted-out`

#### Scenario: M1 eight days after the last M1

- **GIVEN** a member got M1 8 days ago and no other activation email since
- **WHEN** M1 is sent for that member
- **THEN** it is skipped with reason `cap`; J3 8 days after a J3 is skipped the same way

#### Scenario: No 90-day cap

- **GIVEN** a member got F1 40 days ago
- **WHEN** J3 or M1 is sent for that member
- **THEN** it is sent

#### Scenario: SES fails

- **WHEN** SES rejects an activation email
- **THEN** the result is `failed` and no send row is left for it

#### Scenario: Candidates launch, SES may have sent it

- **WHEN** SES answers a 5xx for the Candidates launch, with an empty, HTML or XML body, or answers a 2xx or 3xx whose body is unreadable or comes too late, or the request times out, or the connection is lost after it was sent
- **THEN** the result is `failed` with reason `send-unconfirmed`, the send row is kept, and the next run skips the member as `cap`

#### Scenario: Candidates launch, SES refused or was not reached

- **WHEN** SES answers a 4xx (throttling included, with or without a body) for the Candidates launch, or no connection was made (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH` or `ENETUNREACH` while connecting, or a connect timeout; the SDK code `UnknownEndpoint` alone does not say so), or the TLS certificate was refused (expired, self-signed, unverifiable, or for another host), or TLS could not be agreed (`EPROTO`), or the credentials could not be loaded (`CredentialsError`, whatever status its endpoint gave)
- **THEN** the result is `failed` without a reason and no send row is left, so the next run sends

#### Scenario: Another kind, SES answers a 5xx

- **WHEN** SES answers a 5xx for any other activation email
- **THEN** the result is `failed` without a reason, no send row is left, and the SDK keeps its default retries

#### Scenario: T3 about the same member

- **GIVEN** a member got T3 about Maya 400 days ago
- **WHEN** T3 about Maya is sent for that member
- **THEN** it is skipped with reason `cap`; T3 about Sam, or T3 about Maya to another member, is sent

#### Scenario: T2 then T3

- **GIVEN** a member got T2 about Beta 20 UTC dates ago
- **WHEN** T3 or T2 about another team is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: T3 then T2

- **GIVEN** a member got T3 about Sam 10 UTC dates ago
- **WHEN** T2 or T3 about another member is sent for that member today
- **THEN** it is skipped with reason `cap`

#### Scenario: Thirty UTC dates

- **GIVEN** a member's last T2 or T3 went out at 00:00 UTC 29 UTC dates before today
- **WHEN** T2 or T3 is sent for that member
- **THEN** it is skipped with reason `cap`; one sent a millisecond earlier, 30 UTC dates before today, does not block it

#### Scenario: Other kinds

- **GIVEN** a member got T2 or T3 8 days ago
- **WHEN** F1, J3, M1 or "Update your team" is sent for that member
- **THEN** it is sent; and F1, J3, M1 or "Update your team" 8 days ago does not block T2 or T3

#### Scenario: Candidates launch the day after another email

- **GIVEN** a member got "Update your team" yesterday
- **WHEN** the Candidates launch is sent for that member
- **THEN** it is sent; and F1, J3, M1, "Update your team", T2 or T3 the next day is skipped with reason `cap`

#### Scenario: Candidates launch again

- **GIVEN** a member got the Candidates launch 900 days ago
- **WHEN** it is sent for that member, or by two runs at the same time for a member who never got it
- **THEN** the first case is skipped with reason `cap`, and the second sends one email

### Requirement: LabOS gets a copy of F1, M1 and "Update your team" only

A real send of F1 (`team-viewers`), M1 (`member-viewers`) or "Update your team" (`team-update`, LAB-3606) SHALL BCC `LABOS_EMAIL` when that variable is set and, after trim, it is not the recipient address. J3, T2, T3 and the Candidates launch SHALL have no BCC. When `LABOS_EMAIL` is empty or unset, no email SHALL have a BCC.

#### Scenario: M1 copies LabOS

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** M1 is sent to a member whose email is not that address
- **THEN** the email BCCs `labos@example.com`

#### Scenario: The recipient is LabOS

- **GIVEN** `LABOS_EMAIL` is the recipient's email
- **WHEN** F1 or M1 is sent to that member
- **THEN** the email has no BCC

#### Scenario: J3

- **GIVEN** `LABOS_EMAIL` is set
- **WHEN** J3, T2, T3 or the Candidates launch is sent
- **THEN** the email has no BCC

#### Scenario: Update your team

- **GIVEN** `LABOS_EMAIL` is `labos@example.com`
- **WHEN** "Update your team" is sent to a lead whose email is not that address
- **THEN** the email BCCs `labos@example.com`

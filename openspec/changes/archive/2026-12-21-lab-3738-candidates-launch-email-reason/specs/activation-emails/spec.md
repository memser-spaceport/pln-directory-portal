## ADDED Requirements

### Requirement: Candidates launch, why the reader gets it

After the greeting the email SHALL say why the reader gets it (LAB-3738), by how many teams they lead have an open role:

- one: "You get this email because your team, <Team name>, has open roles on the PL job board.", the name linked to `/teams/<uid>`;
- several: "You get this email because your teams have open roles on the PL job board.", "open roles" linked to `/jobs`;
- none: "You get this email because you lead a team in the PL Portfolio. See the PL job board.", "PL job board" linked to `/jobs`.

These links SHALL have no UTM values. The team name SHALL be escaped and on one line; for a blank name the first sentence SHALL be "You get this email because your team has open roles on the PL job board.", "open roles" linked to the team page. The plain text SHALL have the same sentences, with the URL in parentheses right after the linked words.

#### Scenario: One led team with an open role, one without

- **GIVEN** a lead of two selected teams, and only one of them has an open role
- **WHEN** the email is made
- **THEN** it names that team and links its page

#### Scenario: A founder title on the team with roles

- **GIVEN** a lead of a team with no open role, who only has a founder title on another team that has open roles
- **WHEN** the email is made
- **THEN** it says they lead a team in the PL Portfolio, and links the Job Board

### Requirement: Candidates launch, which open roles count

For that sentence only selected teams where the person has the team lead mark SHALL count, each once. An open role SHALL be one the Candidates page counts (`openRolesWhere`: `teamUid` set, `inactiveAt` null, `publishedAt` set, status not hidden) with no `boardGroup`: a board-group role is its own group on the board and is not on the host team's page.

#### Scenario: Only board-group roles

- **GIVEN** a lead of a team whose only open roles have the `boardGroup` "MetaMask"
- **WHEN** the email is made
- **THEN** it has the sentence for no open roles; with one open role of the team's own as well, it names the team

#### Scenario: A role that was taken down

- **GIVEN** a lead of a team whose only role is inactive, not published or in a hidden status
- **WHEN** the email is made
- **THEN** it has the sentence for no open roles

## MODIFIED Requirements

### Requirement: Candidates launch, the email

The Candidates launch email (LAB-3728, kind `candidates-launch`) SHALL have the subject "Find candidates for your roles" and, centred: a picture of the Candidates page, "Hi <first name>,", the sentence that says why the reader gets it (below), one paragraph and the button "Browse candidates". The paragraph SHALL be "The Job Board has a new Candidates page. It lists job seekers from outside the PL network. Each person created a job profile and is open to hearing from network teams. You can filter by your open roles, read their CVs and reach out with one message." (LAB-3738). The picture and the button SHALL link to `/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email`, the values the frontend reads, with no role filter. It SHALL have no came-back check and no profile-update pause.

It SHALL be sent with no SDK retries (`maxRetries: 0`), because a retry after a lost answer could send it twice. When SES may have sent it (a 2xx or 3xx whose body was late or unreadable, a 5xx, a timeout or a lost connection after the request went), the send row SHALL be kept and the result SHALL be `failed` with reason `send-unconfirmed`; the run response counts these in `sendUnconfirmed`. A person SHALL check SES (the recipient's mail log) before deleting that member's `ActivationEmailSend` row to let a later run send again. Every other failure (a 4xx such as throttling, no connection, a connect timeout, a refused TLS certificate, no credentials) SHALL release the row as for the other kinds. A socket error once connected SHALL keep the row, whatever code the SDK gives it: a missed email is better than two. An error with no request behind it (no region, bad parameters, a mail that could not be built) SHALL release the row. Reading an SES error for the log SHALL never throw, whatever it holds (an empty or HTML 4xx or 5xx body gives no message), so the row is always released or kept. Only this email behaves so; every other kind still releases its row on a 5xx and uses the SDK default retries.

#### Scenario: A member who was here today

- **GIVEN** a member of the audience who visited LabOS and edited their profile today
- **WHEN** the launch email is sent for them
- **THEN** it is sent

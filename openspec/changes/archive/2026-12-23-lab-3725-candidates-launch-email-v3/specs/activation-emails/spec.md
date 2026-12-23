## ADDED Requirements

### Requirement: Candidates launch, the role filter in the link

When the teams that put the reader in the audience have 1 to 5 open roles in total (`MAX_FILTER_ROLES`; openings, not different titles), and at least one candidate on the Candidates page fits one of them, the link to the page SHALL have `role`, the page's own filter (LAB-3725): the titles of the open roles of all those teams, trimmed, each once, team by team, newest first in each, joined with "|" (a "|" inside a title as the text "%7C", as the frontend's `encodeFilterValues` does). The page shows people who fit any of them. Otherwise, and when the whole URL would be longer than 2,000 characters, the link SHALL have no `role`: a part of the roles would hide people who fit the others.

Who fits SHALL be decided as the page does it: the candidates of `eligibleAspirantWhere`, and the keywords of the role titles in their profile and CV text (`candidateHaystack`, `roleKeywords`, twins of the frontend's). The candidates SHALL be read once per run, before the first email, and only when a listed person's team has an open role; a failed read SHALL stop the run with nothing sent.

#### Scenario: Two teams with open roles

- **GIVEN** a lead of two selected teams with the open roles "Designer" and "CTO", and "CTO" and "Analyst"
- **WHEN** the email is made
- **THEN** its link filters by Designer, CTO and Analyst

#### Scenario: Too many roles

- **GIVEN** a lead of two teams with 3 open roles each
- **WHEN** the email is made
- **THEN** the link opens the Candidates page with no role filter

#### Scenario: Nobody fits

- **GIVEN** a team whose only open role is "Designer", and no candidate on the page has that word in their profile or CV, or the only one who does is not looking for a job
- **WHEN** the email is made
- **THEN** the link opens the Candidates page with no role filter

## MODIFIED Requirements

### Requirement: Candidates launch, the email

The Candidates launch email (LAB-3728, kind `candidates-launch`) SHALL have the subject "Find candidates for your roles" and, the preheader "Job seekers from outside the PL network, open to hearing from network teams." and, centred, in this order: a picture of the Candidates page, "Hi <first name>,", one paragraph, the button "Browse candidates" and, 24px below it, a small line (13px, #455468, the link in the brand blue) that says why the reader gets it (below). The paragraph SHALL be "Introducing "Candidates" page: job seekers from outside the PL network. Each person created a job profile and is open to hearing from network teams. Filter by your open roles, read their CVs and reach out with a short message." (LAB-3725); for a reader with no open role on any of these teams (`no-open-roles`, below) its last sentence SHALL be "Filter by role, read their CVs and reach out with a short message." The picture and the button SHALL link to `/jobs/candidates?utm_source=job_candidates_announcement_email&utm_medium=email`, the values the frontend reads, with the role filter below. The footer SHALL have "Manage preferences" and "Unsubscribe" but not the line "You received this email because you are a member of the Protocol Labs network.", in the HTML and in the plain text (`hideFooterReason`); every other email keeps that line. It SHALL have no came-back check and no profile-update pause.

It SHALL be sent with no SDK retries (`maxRetries: 0`), because a retry after a lost answer could send it twice. When SES may have sent it (a 2xx or 3xx whose body was late or unreadable, a 5xx, a timeout or a lost connection after the request went), the send row SHALL be kept and the result SHALL be `failed` with reason `send-unconfirmed`; the run response counts these in `sendUnconfirmed`. A person SHALL check SES (the recipient's mail log) before deleting that member's `ActivationEmailSend` row to let a later run send again. Every other failure (a 4xx such as throttling, no connection, a connect timeout, a refused TLS certificate, no credentials) SHALL release the row as for the other kinds. A socket error once connected SHALL keep the row, whatever code the SDK gives it: a missed email is better than two. An error with no request behind it (no region, bad parameters, a mail that could not be built) SHALL release the row. Reading an SES error for the log SHALL never throw, whatever it holds (an empty or HTML 4xx or 5xx body gives no message), so the row is always released or kept. Only this email behaves so; every other kind still releases its row on a 5xx and uses the SDK default retries.

#### Scenario: A member who was here today

- **GIVEN** a member of the audience who visited LabOS and edited their profile today
- **WHEN** the launch email is sent for them
- **THEN** it is sent

### Requirement: Candidates launch, why the reader gets it

Under the button the email SHALL say why the reader gets it (LAB-3738, LAB-3725), by the open roles of the teams that put them in the audience (the lead mark, or a founder or recruiting title, LAB-3743):

- their only such team has an open role (`one-team`): "You are getting this email since your team shows open roles on the Job Board.";
- they have more than one such team and at least one has an open role (`several-teams`): "You are getting this email since one of your teams shows open roles on the Job Board.";
- none has an open role (`no-open-roles`): "You are getting this email because you are on a team in the PL Portfolio. See the Job Board."

"Job Board" SHALL link to `/jobs`, with no UTM values. The line SHALL name no team and no role. No sentence SHALL say the reader leads a team: founders and recruiters get the email too. The plain text SHALL have the same line, with the URL in parentheses after "Job Board". When the line wraps in the HTML, "on the Job Board." and "See the Job Board." SHALL stay in one piece (non-breaking spaces); the plain text SHALL have plain spaces.

#### Scenario: Two teams, one with an open role

- **GIVEN** a lead of two selected teams, and only one of them has an open role
- **WHEN** the email is made
- **THEN** it says "one of your teams shows open roles"

#### Scenario: A founder title on the team with roles

- **GIVEN** a lead of a team with no open role, who has a founder title and no lead mark on another team that has open roles
- **WHEN** the email is made
- **THEN** it says "one of your teams shows open roles"

### Requirement: Candidates launch, which open roles count

For that line and the role filter the selected teams where the person has the team lead mark, or a founder or recruiting title, SHALL count, each once. An open role SHALL be one the Candidates page counts (`openRolesWhere`: `teamUid` set, `inactiveAt` null, `publishedAt` set, status not hidden) with no `boardGroup`: a board-group role is its own group on the board and is not on the host team's page.

#### Scenario: Only board-group roles

- **GIVEN** a lead of a team whose only open roles have the `boardGroup` "MetaMask"
- **WHEN** the email is made
- **THEN** it has the line for no open roles and no role filter; with one open role of the team's own as well, it has the line for one team and filters by that role only

#### Scenario: A role that was taken down

- **GIVEN** a lead of a team whose only role is inactive, not published or in a hidden status
- **WHEN** the email is made
- **THEN** it has the line for no open roles and no role filter

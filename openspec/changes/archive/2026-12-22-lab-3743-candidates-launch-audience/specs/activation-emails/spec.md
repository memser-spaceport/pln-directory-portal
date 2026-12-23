## MODIFIED Requirements

### Requirement: Candidates launch, why the reader gets it

After the greeting the email SHALL say why the reader gets it (LAB-3738), by how many of the teams that put them in the audience (the lead mark, or a founder or recruiting title, LAB-3743) have an open role:

- one: "You get this email because your team, <Team name>, has open roles on the PL job board.", the name linked to `/teams/<uid>`;
- several: "You get this email because your teams have open roles on the PL job board.", "open roles" linked to `/jobs`;
- none: "You get this email because you are on a team in the PL Portfolio. See the PL job board.", "PL job board" linked to `/jobs`. No sentence SHALL say the reader leads a team: founders and recruiters get the email too.

These links SHALL have no UTM values. The team name SHALL be escaped and on one line; for a blank name the first sentence SHALL be "You get this email because your team has open roles on the PL job board.", "open roles" linked to the team page. The plain text SHALL have the same sentences, with the URL in parentheses right after the linked words.

#### Scenario: One led team with an open role, one without

- **GIVEN** a lead of two selected teams, and only one of them has an open role
- **WHEN** the email is made
- **THEN** it names that team and links its page

#### Scenario: A founder title on the team with roles

- **GIVEN** a lead of a team with no open role, who has a founder title and no lead mark on another team that has open roles
- **WHEN** the email is made
- **THEN** it names that other team and links its page

### Requirement: Candidates launch, which open roles count

For that sentence the selected teams where the person has the team lead mark, or a founder or recruiting title, SHALL count, each once. An open role SHALL be one the Candidates page counts (`openRolesWhere`: `teamUid` set, `inactiveAt` null, `publishedAt` set, status not hidden) with no `boardGroup`: a board-group role is its own group on the board and is not on the host team's page.

#### Scenario: Only board-group roles

- **GIVEN** a lead of a team whose only open roles have the `boardGroup` "MetaMask"
- **WHEN** the email is made
- **THEN** it has the sentence for no open roles; with one open role of the team's own as well, it names the team

#### Scenario: A role that was taken down

- **GIVEN** a lead of a team whose only role is inactive, not published or in a hidden status
- **WHEN** the email is made
- **THEN** it has the sentence for no open roles

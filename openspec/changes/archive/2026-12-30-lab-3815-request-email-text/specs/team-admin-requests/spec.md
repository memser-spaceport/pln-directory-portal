## MODIFIED Requirements

### Requirement: TAR-5. Emails

Emails SHALL be sent only while `TEAM_ADMIN_REQUEST_EMAILS_ENABLED` is `true` in any letter case, and `IS_EMAIL_ENABLED` still applies. A new request SHALL be mailed to each reviewer on their own, an answer to the member who asked. An email SHALL NOT go to a deleted member or to an address marked inactive, and SHALL NOT go to the team's application addresses. Emails SHALL be sent after the commit, and a failed email SHALL change nothing.

The email to a reviewer SHALL show the member's name, title and, when it is known, since when they are on the team, because anyone can join a team. Its text SHALL be one sentence that says who asks to edit the page of which team, with the member's name linked to their profile and the team's name linked to the team page; the plain-text version SHALL give the two addresses below the sentence. What an approval opens is said on the page, beside the buttons, not in the email. Its button SHALL open `/teams/<uid>?accessRequest=<requestUid>`. No link SHALL decide or sign in. A member or team name and a title SHALL be one line without `://` or `www.`, so that a mail program does not make a link of them.

#### Scenario: The setting is off

- **WHEN** a member asks and a lead approves with the setting unset
- **THEN** the member is a Team Admin and no email is sent

#### Scenario: A reviewer gets the request

- **WHEN** Ada of the team Acme asks, and the emails are on
- **THEN** the reviewer reads "Ada is a member of the Acme team and is requesting access to edit the team profile page."
- **AND** "Ada" opens her profile, "Acme" the team page, and the button the request

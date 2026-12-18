## ADDED Requirements

### Requirement: Email masthead logo in dark mode

The masthead of every email on the shared layout (`emailShell`: the activation emails F1, M1, J3 and "Update your team", and the job-match suggested-candidates, candidate-intro and time-request emails) SHALL show the black Protocol Labs logo with a white outline, `{WEB_UI}/images/email/digest-logo-protocol-labs.png` (the digest's file), at 198x49 so that the logo itself stays about 193px wide. The outline SHALL keep the logo visible when Gmail's forced dark mode darkens the header, which it does to backgrounds and text but never to images.

#### Scenario: Gmail dark mode

- **GIVEN** a Gmail app in dark mode, which darkens the white header
- **WHEN** an email on the shared layout is opened
- **THEN** the logo stays visible through its white outline

#### Scenario: Light mode

- **GIVEN** a mail app in light mode
- **WHEN** the email is opened
- **THEN** the outline does not show on the white header and the logo looks as before

## MODIFIED Requirements

### Requirement: Update your team, content

The subject SHALL be F1's: "{N} people viewed {Team} in the last 2 weeks", and the preheader F1's. The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date."; F1's viewers card "{N} viewers in the last 2 weeks" with the role mix; the card with the rows, only when there is one, titled "Increase your product’s reach by keeping your profile up to date"; both card titles in Inter 16/24 medium (500), as F1's card; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count: signed-in viewers and visitors who were not signed in. In every "{Team}’s" a name ending in "s" SHALL take only the apostrophe ("Protocol Labs’").

Each row SHALL start with its icon, 20px square in the link colour (#1B4DFF), 2px below the top of the title's 24px line and 12px before the text, from `{WEB_UI}/images/email/email-icon-<name>@3x.png` (a 60x60 PNG; email clients draw no SVG): `target` for focus areas, `clock` for Office Hours, `tag` for the deal and `calendar-blank` for events (Phosphor, regular). Then a semibold 15/24 title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add a deal for network teams", with "Increase your product’s reach with a deal, like 10% off.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false`
- **WHEN** the email is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with a row
- **WHEN** their emails are rendered
- **THEN** both card titles are "Increase your product’s reach by keeping your profile up to date", without the team name"

#### Scenario: No row

- **GIVEN** the team "Acme" with 2 signed-in viewers and no row
- **WHEN** its email is rendered
- **THEN** the subject is "2 people viewed Acme in the last 2 weeks", and the email has the viewers card and the buttons and no to-do card

#### Scenario: Row icons

- **GIVEN** a lead with all four rows
- **WHEN** the email is rendered
- **THEN** the rows start with the target, clock, tag and calendar icons, in that order, each 20x20 with an empty alt text

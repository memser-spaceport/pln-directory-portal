## MODIFIED Requirements

### Requirement: Update your team, the email

The subject SHALL be "{N} people viewed {Team} in the last 2 weeks" (F1's subject) with the views block, and "{K} ways to keep {Team} up to date" without it, K being the number of rows ("1 way" for one). The body SHALL have, in order: "Hi {first name}," ("Hi there," without a name); with the views block "{N} people viewed {Team}’s profile in the last 2 weeks. Make sure what they see is up to date." and F1's viewers card with the role mix, else "Keep {Team}’s profile up to date with {K} quick steps." ("one quick step" for one); the card with the rows, when there is one, titled "Ways to keep {Team}’s profile up to date" with the views block and "Add to {Team}’s profile" without it; the button "Keep your team profile up to date" to the team page; the button "See who viewed {Team}" to the viewers page, only with the views block and unless `TEAM_VIEWERS_PAGE_ENABLED` is `false`; then the shared activation footer. N SHALL be F1's count. In every "{Team}’s" a name ending in "s" SHALL take only the apostrophe ("Protocol Labs’").

Each row SHALL have an empty circle, a bold title that is the row's link, and one line of detail: "Add focus areas", with "Show what your team works on.", to the team profile; "Set up Office Hours", with "{N} members viewed your profile this month.", to the lead's own profile; "Add a deal for network teams", with "For example, 10% off your product.", to the Deals page; "Add events you’re going to", with "{Event} is in {City} on {dates}." for the team's first matching event (F3's order, place and dates), to the Events section of the team profile (`#events`). Every link of the body SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=team_update`. The email SHALL name no viewer.

#### Scenario: The viewers page is off

- **GIVEN** `TEAM_VIEWERS_PAGE_ENABLED` is `false` and the email has the views block
- **WHEN** it is rendered
- **THEN** it has no "See who viewed {Team}"

#### Scenario: An online event

- **GIVEN** the team's first matching event has no place
- **WHEN** the email is rendered
- **THEN** the row says "{Event} is on {dates}."

#### Scenario: The title of the to-do card

- **GIVEN** the teams "Acme" and "Protocol Labs", each with the views block and a row
- **WHEN** their emails are rendered
- **THEN** the card titles are "Ways to keep Acme’s profile up to date" and "Ways to keep Protocol Labs’ profile up to date"

#### Scenario: Without the views block

- **GIVEN** the team "Acme" without the views block
- **WHEN** its email is rendered with one row, and with two
- **THEN** the intro is "Keep Acme’s profile up to date with one quick step." and "Keep Acme’s profile up to date with 2 quick steps.", and the card title is "Add to Acme’s profile"

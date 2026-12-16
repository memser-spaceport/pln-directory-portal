## ADDED Requirements

### Requirement: F3 Add events you're going to, who gets it

F3 (LAB-3599, kind `team-events`) SHALL go to the team leads F1 picks (a current `teamLead` role; a member who is not deleted, not access level `Rejected` and not approval `REJECTED`) of each non-`INACTIVE` team that is public, has at least one matching event and lists no upcoming event. A team whose profile a logged-out visitor can't open (access level `L0`, `isTeamHiddenFromPublic`) SHALL NOT get F3; F1's lead rule does not change.

A matching event SHALL be approved and not deleted, start after now and within the next 30 days (`F3_EVENT_WINDOW_DAYS`), belong to a gathering (without one nobody can be marked as going), and match the team by city or by focus area:

- City: the city of one of the team's locations (`location`, `locations`) SHALL be the city of the gathering, of the event's place, or of the venue address. The city of a label is its text up to the first comma; a venue address can give more than one, each comma-separated part without its words that contain a digit. Names SHALL be compared without letter case, accents and repeated spaces, and after a small alias map ("New York City" and "NYC" are New York, "Bengaluru" is Bangalore, "Lisboa" is Lisbon, "DC" is Washington).
- Not a city: "Others", a country name, also a short, old or common one ("USA", "Turkey", "England"), and a US state. A city-state such as Singapore SHALL stay a city. "New York" and "Washington" SHALL be the city, except as the last part of an address before the country when an earlier part without a number can be the city ("Rochester, New York 14604").
- Two countries: when both sides name a country and the countries differ, the city SHALL NOT match. The country is the last part of the label that names one, else the one stored with the gathering or the place. A US state means the United States. A side that names no country SHALL match any.
- Online: an event with format `VIRTUAL` SHALL NOT match by city.
- Focus area: one of the event's tags SHALL equal, without letter case, the title of one of the team's focus areas or of its top-level area. The events portal's codes SHALL be read as `FA1` Digital Human Rights, `FA2` Economies & Governance, `FA3` AI & Robotics and `FA4` Neurotech.

A team SHALL count as listing an upcoming event when its profile's Events section has one (a current team member going to a visible event that has not ended, with `showOnProfile` true) or when the team itself is associated with such an event (`PLEventAssociation`, for example as host).

There SHALL be no attendance threshold. F3 SHALL go through `ActivationEmailService.send` with the team's uid, `profilePrompt: false` and no came-back check, and SHALL NOT be copied to `LABOS_EMAIL`. On top of the 7-day gap, the same member SHALL get F3 about the same team only when none went out on today's UTC date or the 29 UTC dates before it (`F3_REPEAT_DAYS`); a send about another team SHALL NOT block it. A lead SHALL get at most one F3 per run, about the team whose first event is a city match, then starts soonest, then by team name; a team already mailed to that lead inside the repeat window SHALL be skipped with reason `cap` and the next team tried. When the send itself is skipped, no other team SHALL be tried.

#### Scenario: City match

- **GIVEN** Acme's location is "Lisbon, Portugal", it lists no upcoming event, and an approved event of the gathering "lisbon" starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: City only in the venue address

- **GIVEN** Acme's location is "San Francisco, United States" and an event of the gathering "USA" at "415 Mission St, San Francisco, CA 94105, USA" starts in 4 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event, and the leads of a team whose location is "USA" do not

#### Scenario: Same city name in another country

- **GIVEN** Acme's location is "Cambridge, MA" and an event of the gathering "Cambridge, United Kingdom" starts in 10 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3; a team in "London, Canada" still matches a gathering "London" with no country

#### Scenario: Another name of the city

- **GIVEN** Acme's location is "New York City, NY, United States" and an event of the gathering "new york" starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: State in the venue address

- **GIVEN** Acme's location is "New York, United States" and an event of the gathering "USA" at "10 Main St, Rochester, New York 14604, USA" starts in 10 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: Focus area match

- **GIVEN** Acme has the focus area "Robotics" under "AI & Robotics", no location, and an event tagged `FA3` starts in 10 days
- **WHEN** F3 runs
- **THEN** Acme's leads get F3 about that event

#### Scenario: More than 30 days out

- **GIVEN** the only event in Acme's city starts in 31 days
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: The team lists an upcoming event

- **GIVEN** an event in Acme's city starts in 10 days, and a current Acme member is going to another event that has not ended, shown on their profile
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3

#### Scenario: A team that is not public

- **GIVEN** an event in Acme's city starts in 10 days and Acme's access level is `L0`
- **WHEN** F3 runs
- **THEN** no Acme lead gets F3 and Acme's status is `team-not-public`; with access level `L1` or none, its leads get F3

#### Scenario: The same team inside 30 days

- **GIVEN** a lead of Acme got F3 about Acme 29 UTC dates ago
- **WHEN** F3 runs
- **THEN** that lead does not get F3 about Acme, with reason `cap`; one UTC date later they do

#### Scenario: Another activation email inside 7 days

- **GIVEN** a lead of Acme got M1 two days ago
- **WHEN** F3 runs
- **THEN** the lead is skipped with reason `cap`, and no other team of that lead is tried in this run

### Requirement: F3 Add events you're going to, the email

The email SHALL follow Figma 13465:3598. The first matching event is {Event}; city matches SHALL come before focus area matches, each soonest first. The subject SHALL be "Is {Team} going to {Event}?" and the preheader "{Event} is in {City} on {dates}. Is {Team} going?". The body SHALL have, in order: "Hi {first name},"; "{Event} is in {City} on {dates}. If {Team} is going, add it to your team profile so members at the event know to look for you. More events coming up in your network:", without its last sentence when there is one event; a card for each of the first 3 matching events (`F3_MAX_CARDS`, the number the design draws) with the month and day of its start, its name, "{City} · {dates}" and the link "Mark as going"; the button "See all upcoming events"; the link "Add an event that isn’t listed"; then the shared activation footer. {City} SHALL be the city the team shares with the event, in the team's spelling; for a focus area match, the gathering, or the city of the event's place when the gathering is not a city. "in {City}" and "{City} · " SHALL be left out for an online event and an event with no known place. Dates SHALL be in the event's own time zone, else its gathering's, else UTC. The email SHALL show no count of members.

"Mark as going" SHALL open the event's drawer on `/events/all?event=<uid>`, the button `/events/all`, and "Add an event that isn’t listed" `/events/submit?team=<uid>`, or `/events/all` while `EVENTS_LOCAL_SUBMIT_ENABLED` is not `true` and that page does not exist. Every link SHALL carry `utm_source=activation_email&utm_medium=email&utm_campaign=f3`.

#### Scenario: Three events

- **GIVEN** FIL Dev Summit in Lisbon on Dec 9 to 11 is Acme's first of four matching events
- **WHEN** F3 is rendered for its lead
- **THEN** the subject is "Is Acme going to FIL Dev Summit?", the preheader is "FIL Dev Summit is in Lisbon on Dec 9–11. Is Acme going?", and there are three cards, each with "Mark as going", and no member count

#### Scenario: One event

- **GIVEN** Acme has one matching event
- **WHEN** F3 is rendered
- **THEN** there is one card and no "More events coming up in your network:"

### Requirement: F3 Add events you're going to, schedule and on-demand run

F3 SHALL run from a cron (`ACTIVATION_F3_CRON`, default Friday 09:00 UTC) only when `ACTIVATION_F3_ENABLED` is `true` in any letter case, for every team or only for those in `ACTIVATION_F3_TEAM_UIDS` when it is set. The run SHALL log, for each lead it tries, the team, the events in the email and the result, also in a dry run, and SHALL log how many matching teams it left out as `team-not-public` and as `lists-events`. `POST v1/service/activation-emails/team-events/run` (service auth) SHALL run F3 for 1 to 20 given teams, ignoring `ACTIVATION_F3_ENABLED` and `ACTIVATION_F3_TEAM_UIDS` and keeping every send rule. It SHALL report each team's status (`unknown-team`, `no-matching-events`, `team-not-public`, `lists-events`, `no-leads`, `ran`), its matching events and its recipient results. With `renderOnly: true` it SHALL send and record nothing and return the rendered email of each team that has a matching event. A bad body, also one with an unknown key (`renderonly`), SHALL get 400. A sent F3 SHALL be tracked with `eventCount` (all matching events), `shownCount` (the cards) and `cityMatchCount`.

#### Scenario: Cron off by default

- **GIVEN** `ACTIVATION_F3_ENABLED` is unset
- **WHEN** the cron fires
- **THEN** no event or team is read and no email is sent

#### Scenario: Dry run

- **GIVEN** `ACTIVATION_EMAIL_DRY_RUN` is unset and Acme has a matching event
- **WHEN** F3 runs
- **THEN** the log names the lead, Acme and the event, and nothing is sent or recorded

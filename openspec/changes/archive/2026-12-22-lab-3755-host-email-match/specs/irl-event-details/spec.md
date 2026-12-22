## ADDED Requirements

### Requirement: A host email links one member or team

On save, a new or changed host or co-host row with an email SHALL be matched to a member or team when the email, trimmed and ignoring case, is the email of exactly one visible record, members and teams counted together, and the typed name fits that record's name by the rule for its kind. In any other case the row SHALL have no email match and the name rule applies.

#### Scenario: The display name differs from the profile name

- **GIVEN** a visible member "Jane Doe" with the email `jane@example.org`
- **WHEN** a directory admin saves an event with host "Janie Doe" and that email
- **THEN** the host matches Jane

#### Scenario: Two members share the name

- **GIVEN** two visible members "Alex Kim"
- **WHEN** a directory admin saves an event with host "Alex Kim" and the email of one of them
- **THEN** the host matches that one

#### Scenario: An organisation with a person's email

- **GIVEN** a visible team "Protocol Labs" and a visible member "Jane Doe"
- **WHEN** an event is saved with host "Protocol Labs" and Jane's email
- **THEN** the host matches the team by name

#### Scenario: A person with a team mailbox

- **WHEN** an event is saved with host "Jane Doe" and the contact email of the team "Protocol Labs"
- **THEN** the host matches Jane by name

#### Scenario: One address, several records

- **GIVEN** an address that two visible teams have, or a member and a team
- **WHEN** a directory admin saves an event with that address
- **THEN** the host has no email match, and the name rule applies

#### Scenario: A nickname that does not fit the profile name

- **WHEN** a directory admin saves host "Vova" with the email of the member "Volodymyr Koval"
- **THEN** the host has `match: null`

#### Scenario: An address of a hidden member

- **WHEN** an event is saved with the email of a deleted or rejected member
- **THEN** there is no email match, and the name rule applies

### Requirement: Which typed names fit a member

A member SHALL be matched by email only when the last words of the typed name and the profile name are equal, or when every word of the shorter name fits its own word of the longer one, in any order. Words SHALL be split on spaces and hyphens, ignoring case, accents and dots. A last word that is a single letter or a title SHALL NOT count as an equal last word.

#### Scenario: Another first name

- **WHEN** a directory admin saves host "Bob Smith" with the email of the member "Robert Smith"
- **THEN** the host matches Robert

#### Scenario: A part of the name, or another order

- **WHEN** a directory admin saves host "Jane", "Jane D." or "Doe" with the email of the member "Jane Doe", or "Wei Zhang" with the email of "Zhang Wei"
- **THEN** the host matches that member

#### Scenario: Only the first name in common

- **WHEN** a directory admin saves host "Jane Smith" with the email of the member "Jane Doe", or "Morgan Labs" with the email of "Morgan Lee" and no team has that name
- **THEN** the host has `match: null`

#### Scenario: A short first name

- **WHEN** a directory admin saves host "Zac" with the email of the member "Zachary Stone"
- **THEN** the host has `match: null`

### Requirement: What a single letter fits

A typed single letter SHALL fit a word of the profile name that it starts. A single letter of the profile name SHALL fit only the same letter. No longer start of a word SHALL fit.

#### Scenario: An initial in the profile name, typed as a word

- **WHEN** a directory admin saves host "Morgan Labs" with the email of the member "Morgan L."
- **THEN** the host has `match: null`

### Requirement: Initials alone are not a name

When the last words differ, the typed name SHALL have at least one word of 2 or more letters that is not a title, or the member SHALL NOT be matched by email.

#### Scenario: Initials only

- **WHEN** a directory admin saves host "J." or "J. D." with the email of the member "Jane Doe"
- **THEN** the host has `match: null`

### Requirement: A longer typed name may add only titles

When the typed name has more words than the profile name and the last words differ, its words that fit nothing SHALL be only "dr", "prof", "mr", "mrs", "ms", "jr", "sr", "ii", "iii" or "phd", or the member SHALL NOT be matched by email.

#### Scenario: A title or a suffix

- **WHEN** a directory admin saves host "Dr Jane Doe" or "Jane Doe Jr" with the email of the member "Jane Doe"
- **THEN** the host matches Jane

#### Scenario: An organisation named after a person

- **WHEN** a directory admin saves host "Morgan Lee Foundation" or "Lee Foundation" with the email of the member "Morgan Lee"
- **THEN** the host has `match: null`

### Requirement: Which typed names fit a team

A team SHALL be matched by email only when the typed name shares a word with the team name. Single letters and filler words (at least "the", "and", "of", "a", "an", "for", "foundation", "labs", "lab", "network", "dao", "protocol", "inc", "ltd" and "team") SHALL NOT count as shared. A team name of filler words only SHALL count when the typed name has all of its words.

#### Scenario: A filler word in common

- **WHEN** a directory admin saves host "Ethereum Foundation" with the contact email of the team "Filecoin Foundation"
- **THEN** the host has `match: null`

#### Scenario: A team whose name is filler words

- **WHEN** a member saves host "Protocol Labs Events" with the contact email of the team "Protocol Labs"
- **THEN** the host matches the team

### Requirement: The start of a team name counts as a shared word

For a team, the start of a word SHALL count as shared only when it is the one word typed, has 3 or more letters, is not a filler word, and starts the first word of the team name.

#### Scenario: A short team name

- **WHEN** a member saves host "Proto" with the contact email of the team "Protofire Guild"
- **THEN** the host matches the team

### Requirement: A team is found by its exact contact email

A team's email SHALL be its `contactMethod` when that is one email and nothing else, trimmed, ignoring case and without `mailto:`. The email's domain, an address inside other text, `jobReferEmail`, `jobReferCcEmails` and `Member.teamEmail` SHALL NOT match. Any caller, a partner key included, SHALL be able to match a team by email.

#### Scenario: The contact email

- **GIVEN** a visible team "Protocol Labs" with `contactMethod` `mailto:Events@pl.xyz`
- **WHEN** any member saves an event with host "Protocol Labs Events" and the email `events@pl.xyz`
- **THEN** the host matches the team

#### Scenario: Another address of the same domain

- **WHEN** the email is `someone@pl.xyz`
- **THEN** the team is not matched by email

### Requirement: Only someone who may look a member's email up links them by it

A member SHALL be matched by email only when the person saving is a directory admin, or typed their own account email, or has `member.contacts.read` and the member shows their email (`showEmail` is `true`), as in global search. A partner key SHALL NOT match a member by email.

#### Scenario: Forum access alone

- **GIVEN** a member with `forum.write` and without `member.contacts.read`
- **WHEN** they save an event with host "Janie Doe" and Jane's email
- **THEN** nobody is matched, linked or going

#### Scenario: Their own email

- **WHEN** a member without `member.contacts.read` saves host "Paul P." with their own account email, and their profile name is "Paul Publisher"
- **THEN** the host matches them

#### Scenario: A partner key

- **WHEN** a partner key upserts, batches or patches an event with host "Janie Doe" and Jane's email
- **THEN** the host is not matched to Jane

### Requirement: An edit of someone else's event needs the submitter's right too

When the person who saves an event is not the member who submitted it, a member SHALL be matched by email only when both of them may look that email up. An event with no submitter, or a deleted one, SHALL match no member by email on such an edit. This SHALL hold on every route that edits an event. Team matches and picked links SHALL NOT need the submitter's right.

#### Scenario: An admin renames a host

- **GIVEN** a member without `member.contacts.read` submitted an event with host "Jane Do" and Jane's email
- **WHEN** a directory admin changes the host name to "Jane D." and sends the same email
- **THEN** the submitter's read is the same as for an address nobody has, and Jane is not linked or going

#### Scenario: The submitter may look the email up

- **GIVEN** the submitter has `member.contacts.read` and Jane shows her email
- **WHEN** a directory admin makes the same edit
- **THEN** the host matches Jane

### Requirement: A refused email match is silent

A member the caller may not find SHALL be treated as if no member had that email: they SHALL NOT be matched and SHALL NOT count as a second record of the address. The answers of submit, edit, event read, draft read, My Submissions, the curation API and the MCP tool SHALL be the same as for an unknown address.

#### Scenario: A private draft as a probe

- **GIVEN** a member without `member.contacts.read`
- **WHEN** they save one draft with Jane's email and one with an address nobody has, with the same host name, and read both back
- **THEN** both answers are the same, apart from the address typed

#### Scenario: A team address that a hidden email shares

- **GIVEN** an address of a visible team that is also the email of a member the caller may not find
- **WHEN** the caller saves an event with that address and the team's name in the host name
- **THEN** the host matches the team, as it would if no member had the address

### Requirement: Who can read the stored email match

No member, partner or public route SHALL return the stored email match, and no public read SHALL return a host email. The internal routes (`INTERNAL_AUTH_TOKEN` only) and the answer of a directory admin's event `DELETE` return the raw event row, with the match and `hostEmail` in it.

#### Scenario: A signed-out read

- **GIVEN** an event whose host was matched by email
- **WHEN** a signed-out visitor reads the event or the list
- **THEN** the answer has the host's `match`, and neither the email nor the stored email match

### Requirement: An edit keeps an email match while the row stays the same

The email match SHALL be stored per row, apart from the saved link, and looked up again only when the row's name or email changes, trimmed and ignoring case, with the rights of the person who saves and, when that is someone else, of the submitter. Any other edit SHALL keep it, whoever makes it. A new host name sent with no email SHALL drop the match, and the email stored before SHALL NOT be used for the new name. Events saved before this change SHALL stay as they are.

#### Scenario: An unrelated edit by someone with fewer rights

- **GIVEN** an event whose host was matched by email by a directory admin
- **WHEN** its submitter, who could not make that match, changes the description
- **THEN** the match stays

#### Scenario: A new host name without an email

- **GIVEN** an event whose host "Janie Doe" is matched to Jane by email
- **WHEN** a `PATCH` sends `hostName` "Jane Other" and no `hostEmail`
- **THEN** the match is gone, and a later save that sends the same name and the old email does not bring it back

### Requirement: The email decides only when the name gives no single match

When the email of a row is looked up on save and its name alone matches exactly one visible member or team, a match of the email to another one SHALL NOT be stored, and the row matches by name. The email match SHALL be stored when the name alone matches nobody, or two or more, or the same one. This is a decision that narrows requirement 3 of LAB-3755 ("prefer an exact email match over a name match").

#### Scenario: The only member of that name, with another member's email

- **GIVEN** one visible member "Jane Doe" and a visible member "John Doe"
- **WHEN** a directory admin saves an event with host or co-host "Jane Doe" and John's email
- **THEN** the row matches Jane, only Jane is linked and going, and John is not

#### Scenario: A team named like the person whose email was typed

- **GIVEN** a visible team "Morgan Labs" and a visible member "Morgan Lee"
- **WHEN** a directory admin saves an event with host "Morgan Labs" and Morgan's email
- **THEN** the host matches the team, and Morgan is not linked or going

#### Scenario: A person with the mailbox of a team named like them

- **GIVEN** a visible member "Jane Doe" and a visible team "Doe Labs"
- **WHEN** an event is saved with host "Jane Doe" and the contact email of the team
- **THEN** the host matches Jane

### Requirement: A stored email match comes between the saved link and the name

A read SHALL use a row's saved link first (LAB-3655), then its stored email match while that member or team is visible, then the name rule. A stored host email match SHALL apply only while the host name is the name it was saved for. The match SHALL be the same for every viewer, and SHALL add no query to a read.

#### Scenario: A picked namesake with another email

- **GIVEN** two visible members "Alex Kim"
- **WHEN** a host "Alex Kim" is picked as the first and sent with the second one's email
- **THEN** the host matches the first

#### Scenario: Someone gets the typed name later

- **GIVEN** a host "Jane Doe" matched by email to John Doe while no visible member was named "Jane Doe"
- **WHEN** a member "Jane Doe" joins and the event is read, or is saved with that row unchanged
- **THEN** the host is still John, who is the one linked and going

#### Scenario: The picked namesake is renamed

- **GIVEN** a host "Alex Kim" matched by email to one of two members of that name
- **WHEN** that member changes their profile name and the event is read
- **THEN** the host is still that member

#### Scenario: The matched member is hidden later

- **GIVEN** a host matched by email to a member who is deleted later, and one other visible member with the host's name
- **WHEN** the event is read
- **THEN** the host matches that other member by name

## MODIFIED Requirements

### Requirement: A host matches one member or team by exact name

A host or co-host with no saved link (LAB-3655) and no visible stored email match (LAB-3755) SHALL match by name when its name, trimmed and ignoring case, equals the name of exactly one visible member or visible team, counted together. No match, or two or more (two members, two teams, or a member and a team), SHALL give `match: null`. There SHALL be no nickname, partial or fuzzy matching. An empty name SHALL give `match: null`.

#### Scenario: Spaces and case

- **GIVEN** a co-host named " protocol labs" and one team "Protocol Labs"
- **WHEN** the list is read
- **THEN** the co-host matches that team

#### Scenario: Two members share the name

- **GIVEN** an event with host "Alex Kim" and two visible members named "Alex Kim"
- **WHEN** the event is read
- **THEN** the host has `match: null` and keeps its name

#### Scenario: A member and a team share the name

- **GIVEN** an event with host "Filecoin" and both a visible member and a visible team named "Filecoin"
- **WHEN** the event is read
- **THEN** the host has `match: null`

#### Scenario: Nobody has the name

- **GIVEN** an event with host "PL" and no member or team named "PL"
- **WHEN** the event is read
- **THEN** the host has `match: null`

#### Scenario: A short name does not match a full name

- **GIVEN** an event with host "Anuj" and one member named "Anuj Example"
- **WHEN** the event is read
- **THEN** the host has `match: null`

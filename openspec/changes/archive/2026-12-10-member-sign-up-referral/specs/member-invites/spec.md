## ADDED Requirements

### Requirement: INV-3. Sign-up stores the code and the link type

A new member created by sign-up SHALL store `referralCode` and `referralLinkType` when the body sends both and `referralCode` matches `MemberInviteCode.code`. `referralLinkType` SHALL be `invite`, `digest`, or `job_share`. The API SHALL leave both columns null when the code is unknown, the type is unknown, or only one of the two is present. Sign-up SHALL still succeed in that case. A later member update SHALL not change the two columns.

#### Scenario: A known invite code

- **GIVEN** a member invite code `CODE`
- **WHEN** sign-up sends `referralCode` `CODE` and `referralLinkType` `invite`
- **THEN** the new member row stores that code and `invite`

#### Scenario: An unknown code

- **WHEN** sign-up sends a code that is not in `MemberInviteCode`
- **THEN** the new member row stores neither column, and the account is created

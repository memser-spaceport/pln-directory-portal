## ADDED Requirements

### Requirement: get_member returns only the contacts the member page shows

`get_member` SHALL return the contact fields (`email`, `githubHandler`, `discordHandler`, `telegramHandler`, `telegramUid`, `twitterHandler`, `linkedinHandler`, `blueskyHandler`, `linkedinProfile`) with the same rule as AI search's `getMembers` (LAB-3477): all for the connected member's own profile and for a directory admin, none without `member.contacts.read`, and otherwise each field unless the member's privacy settings set its `show*` key to `false`. A hidden field SHALL be `null`. `telegramUid` follows Telegram and `linkedinProfile` follows LinkedIn. A hidden field does not count toward the `contact_read` limit.

#### Scenario: The member hides their email

- **GIVEN** a member with `showEmail: false`
- **WHEN** another member's agent calls `get_member` for them
- **THEN** `email` is `null`

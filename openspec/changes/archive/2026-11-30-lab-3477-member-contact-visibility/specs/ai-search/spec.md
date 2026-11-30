## ADDED Requirements

### Requirement: Member contacts follow the member page rule

The `getMembers` tool SHALL list a member's social handles only where the Directory member page would show them to the asking member (LAB-3477). The member themselves SHALL see all of their own handles. A viewer without `member.contacts.read` (a guest, L0, L1, a Job Aspirant) SHALL see none. A directory admin (`directory.admin.full`) SHALL see all. Any other viewer SHALL see a handle unless the member's privacy settings set its `show*` key to `false`; a member with no saved settings shows all. The tool SHALL never list a member's email. A search SHALL match on name and bio, and on an email or handle only where the viewer may see it: their own, any for an admin, and for other viewers with `member.contacts.read` only where the member's setting is explicitly `true`. The rule lives in `members/member-contact-visibility.ts` and the MCP `get_member` tool uses the same rule.

#### Scenario: A member hides their contacts

- **GIVEN** a member whose privacy settings hide GitHub, Discord, Twitter, LinkedIn, Bluesky and Telegram
- **WHEN** another signed-in member with `member.contacts.read` asks AI search for that member's contact details
- **THEN** the tool result lists none of those handles

#### Scenario: A search names a hidden handle

- **GIVEN** a member who hides their email and GitHub handle
- **WHEN** another member searches for that email or handle
- **THEN** the tool result does not include that member

#### Scenario: The member asks about themselves

- **WHEN** a member asks AI search for their own contact details
- **THEN** the tool result lists all of their handles

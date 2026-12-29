## MODIFIED Requirements

### Requirement: Agents edit teams and projects the member may edit

The `directory` scope SHALL offer `update_team` and `update_project` at `write`, with the same edit rights as the pages: a team lead, a team admin or a directory admin for a team; a member of the project's maintaining or a contributing team, its creator, or a directory admin for a project. `update_team` SHALL change shortDescription, longDescription, website, blog, contactMethod, the social handles (twitter, linkedin, telegram, bluesky), officeHours, moreDetails, name, dateFounded, teamSize, location, locations, fundingStage and industryTags (existing titles). Directory admins MAY also set status to ACTIVE or INACTIVE. `update_project` SHALL change only tagline, description, readMe, lookingForFunding, tags and projectLinks (https links). Both SHALL reject a call that names any other field without changing anything. Team updates SHALL leave the logo, focus areas, members and membership sources untouched. Project updates SHALL leave the logo, name, contributing teams and contributions untouched. Team updates SHALL run the normal team post-update actions and record the change against AI-enriched fields; project updates SHALL reset the project cache.

#### Scenario: Team member who is not a lead

- **WHEN** an agent calls `update_team` for a team where the member is not a lead or a team admin (and not a directory admin)
- **THEN** the call fails and the team is unchanged

#### Scenario: A field the team page does not give an agent

- **WHEN** an agent calls `update_team` with `logo` and `blog`
- **THEN** the call fails naming `logo`, and neither field is saved

#### Scenario: Partial project update

- **WHEN** an agent updates only a project's `tagline`
- **THEN** its contributing teams, contributions and focus areas are unchanged

### Requirement: Agents can do the remaining member actions

The connected agent SHALL be able to do the member actions LabOS allows by hand, except sign-in, email change, editing or deleting other members' forum posts, file uploads, deal redeem codes, AI-app deploy keys, and team delete (a directory admin deletes a team on its page). Each action SHALL be its own tool, SHALL call the same service as the page, and SHALL use that page's permission check. A call that names a field the tool does not accept SHALL change nothing.

The `profile` scope SHALL offer investor profile, privacy, role on a team the member already belongs to, an existing project contribution, the profile role label, photo delete, recommendation notification settings, job apply and interest, guide comments, office hours, Demo Day and pitch actions that are not file uploads, deal submit and request, support, notification delete, and roadmap create, edit, pin and unpin when the member has that roadmap permission.

The `directory` scope SHALL offer team fund profile, membership sources (directory admins only), community tags, roster edits (by the role rules of `team-roles`), team create, enrichment review, and project create and delete. The directory scope SHALL NOT offer a tool that creates, updates, closes, or deletes an ask.

The `events` scope SHALL offer event submit, an update of the member's own RSVP details, and a presence request.

The `news` scope SHALL offer upvote and remove upvote.

The `ai_apps` scope SHALL offer delete, deployment delete, access, public paths, and feedback submit. It SHALL NOT accept a bundle, a secret, or a deploy key.

The `investors` scope SHALL offer warm-intro regenerate, list membership, pathfinder correction and crosswalk resolve, clear refer, and sourced-founder review, each behind the same edit permission as that page.

#### Scenario: Investor profile

- **WHEN** an agent calls `update_my_investor_profile` with `investmentFocus`
- **THEN** the member's investor profile saves that focus and no other member is changed

#### Scenario: Fund profile by a member who is not a lead

- **WHEN** an agent calls `update_team_fund_profile` for a team the member does not lead or administer
- **THEN** the call fails and `isFund` is unchanged

#### Scenario: Membership sources

- **WHEN** an agent who is not a directory admin calls `update_team_membership_sources`
- **THEN** the call fails and the team's sources are unchanged

#### Scenario: No team delete

- **WHEN** an agent with `directory: write`, for a directory admin too, lists tools or calls `delete_team`
- **THEN** no `delete_team` tool is listed, the call is refused as an unknown tool, and the team is unchanged

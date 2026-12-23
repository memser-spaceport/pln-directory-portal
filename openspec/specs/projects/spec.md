# projects Specification

## Purpose

What `POST /v1/projects` and `PUT /v1/projects/:uid` store from the request body. This spec covers saving only; reading, listing and deleting projects are not described here yet.

## Requirements

### Requirement: A save stores only the project's own fields

A create or update SHALL take from the body only these fields of the project: `name`, `tagline`, `description`, `readMe`, `contactEmail`, `lookingForFunding`, `projectLinks`, `kpis`, `tags`, `osoProjectName`, `logoUid` and `maintainingTeamUid`, plus the lists `contributingTeams`, `contributions` and `focusAreas`. Every other key SHALL be ignored, including `id`, `uid`, `createdBy`, `score`, `isFeatured`, `isDeleted`, `createdAt`, `updatedAt`, related records and unknown keys. `createdBy` SHALL be set on create to the member who sends the request.

An update SHALL leave a field that is not in the body as it is. `contactEmail` SHALL be stored in lower case. A `null` or empty string `contactEmail` SHALL be stored as `null`.

#### Scenario: Extra keys

- **WHEN** a create or update body has `isFeatured`, `isDeleted` or an unknown key next to the project's fields
- **THEN** the project's fields are saved and the extra keys are not

#### Scenario: Cleared email

- **WHEN** an update sends `contactEmail: ""`
- **THEN** the stored contact email is `null`

### Requirement: Related records are set from uids

The service SHALL read only uids from the lists. Names, titles and other values in an item SHALL be ignored.

- `contributingTeams`: a create connects each team `uid`. An update replaces the project's contributing teams with the sent ones; with no list, it removes them all.
- `focusAreas`: each focus area `uid` is stored with its ancestor areas. An update replaces the stored focus areas with the sent list.
- `contributions` on create: one contribution per item with a `memberUid`. An item without a `memberUid`, or with `isDeleted`, SHALL create nothing.
- `contributions` on update: an item without a `uid` and without `isDeleted` adds a contribution for its `memberUid`. An item with a `uid` and `isDeleted` removes that contribution. Other contributions stay.

#### Scenario: New project with contributors

- **WHEN** a create sends `contributions: [{ memberUid }, { uid }, { memberUid, isDeleted: true }]`
- **THEN** only one contribution is created, for the first item

### Requirement: Values are checked before a save

A value of the wrong type, a `contributions` item with neither `uid` nor `memberUid`, or a create without a required field SHALL answer `400` with a message that names the field, and nothing SHALL be saved.

A `contactEmail`, `projectLinks` or `kpis` value that does not match the schema SHALL be left out of the save, and the rest SHALL be saved. An empty string `contactEmail` is not left out; it clears the email.

#### Scenario: Wrong type

- **WHEN** a body sends `name: 5`
- **THEN** the API answers `400`

#### Scenario: A stored value that does not match

- **WHEN** an update sends back a `contactEmail` that is not an email address
- **THEN** the other fields are saved and the stored contact email stays as it is

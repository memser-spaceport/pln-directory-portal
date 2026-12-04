## Why

In the J3 "New roles for you" email (LAB-3505), "Keep your profile up to date" opened `/settings/profile`. It should open the profile of the person the email is for.

## What Changes

- `j3Links` and `J3EmailArgs` take the recipient's member uid; the link is `/members/<member uid>` with the J3 UTM parameters, in the HTML and the text part.
- `NewRolesEmailRunner` passes the member uid, for the send and for `renderOnly`.

## Capabilities

### Modified Capabilities

- `activation-emails`: the J3 profile link opens the recipient's own member page.

## Impact

- No schema, contract or env change. F1 links to the team page (`/teams/<uid>?edit=profile`), not to settings, so it is unchanged.

## Why

PLAA needs the invite code and the link type for each LabOS sign-up. `MemberInviteCode` stores the inviter's code. Sign-up did not store which code was used.

## What Changes

- Add `Member.referralCode` and `Member.referralLinkType`.
- Set both on sign-up when the code exists. Leave both null otherwise.
- Do not change the columns on a later member update.

## Capabilities

### Modified Capabilities

- `member-invites`: sign-up stores the code and the link type.

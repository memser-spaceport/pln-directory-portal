## Why

The cache reset, the Airtable sync and the analytics event ran inside the database transaction of a sign-up. When one was slow, Prisma closed the transaction after 5 seconds: the person got a 500 and no account (LAB-3781).

## What Changes

- These steps start after the commit, and the answer does not wait for them. A failed or slow step is logged.
- The member and the team link are saved in one transaction. Before, a team that could not be attached left a member behind, and a second try got 409.

## Capabilities

### New Capabilities

- `member-sign-up`: how a self-service sign-up saves a member, and what runs after it.

## Impact

- `apps/web-api/src/members/members.service.ts`
- `apps/web-api/src/members/members.hooks.service.ts` (also used by the back office member create)

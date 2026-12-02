## Why

Invite emails carry a sign-in token in the link URL. PostHog recorded those URLs, so tokens ended up in analytics and the warehouse, and each one stayed usable for 10 days. A shorter lifetime limits how long any leaked token works.

## What Changes

- Login tokens in SPV spotlight and team pitch invite links expire after 72 hours instead of 10 days.
- One constant in the auth module sets that lifetime for every issuer.

## Capabilities

### Modified Capabilities

- `spv-spotlights`: invite login links expire after 72 hours.

## Impact

Spotlight emails, team pitch invites, and `export-spotlight-investor-login-links.ts`. An investor who opens an invite after 72 hours signs in through the normal sign-in, with the email prefilled by the frontend.

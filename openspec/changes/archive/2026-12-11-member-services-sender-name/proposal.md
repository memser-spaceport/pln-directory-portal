## Why

Activation emails and other LabOS mail that use `SES_SOURCE_EMAIL` go out with no display name. Mail clients then show the mailbox local part (`member-services`). The digest already sends as `Protocol Labs - Member Services`.

## What Changes

- Shared From helper. The display name is fixed. The mailbox stays `SES_SOURCE_EMAIL`.
- Activation emails, other direct SES sends, and notification-service emails that omit `from` use that header.
- A From header with its own display name, or a different mailbox, stays as set.

## Capabilities

### Modified Capabilities

- `activation-emails`: From header uses the digest display name.
- `time-requests`: the time-request email uses that From header.
- `suggested-candidates-email`: the team-lead email uses that From header.

### New Capabilities

- `outgoing-email`: the shared member-services From header and the senders that stay different.

## Impact

- `apps/web-api/src/utils/email/member-services-from.ts`
- `AwsService` and `NotificationServiceClient`
- Callers that pass `SES_SOURCE_EMAIL` as From

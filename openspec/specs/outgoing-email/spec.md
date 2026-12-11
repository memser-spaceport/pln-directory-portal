# outgoing-email Specification

## Purpose

The shared From header for LabOS mail that uses the member-services mailbox.

## Requirements

### Requirement: Shared sender display name

LabOS mail that uses the shared mailbox SHALL send From `"Protocol Labs - Member Services" <mailbox>`. The display name SHALL match the digest sender name. It SHALL NOT come from an environment variable or SSM parameter. The mailbox SHALL stay `SES_SOURCE_EMAIL` when that variable is set. Callers that already use `no-reply@plnetwork.io` when `SES_SOURCE_EMAIL` is unset SHALL keep that mailbox and add the same display name.

This applies to direct SES sends (`AwsService.sendEmail`, `sendEmailWithTemplate`, `sendHtmlEmail`) and to email notifications that omit `from` or pass the shared mailbox with no display name (`NotificationServiceClient.sendNotification`).

A From header that already has a display name SHALL stay unchanged. A different mailbox SHALL stay unchanged.

#### Scenario: Shared mailbox

- **GIVEN** `SES_SOURCE_EMAIL` is `labos@example.com`
- **WHEN** LabOS sends mail from that address with no display name
- **THEN** the From header is `"Protocol Labs - Member Services" <labos@example.com>`

#### Scenario: A different sender

- **GIVEN** an email sets From to `pldemoday@protocol.ai` or to `"Remi Antczak" <remi@plnetwork.io>`
- **WHEN** that email is sent
- **THEN** the From header stays as set

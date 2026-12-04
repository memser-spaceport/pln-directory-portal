## ADDED Requirements

### Requirement: A named public client gets a distinct refresh error

`POST /oauth/token` with `grant_type` `refresh_token` and a non-empty `client_id` SHALL identify the client before it reads the grant.

When `client_id` is not a registered public client, the response SHALL be HTTP 401 and the JSON body `{ "error": "invalid_client" }`. The system SHALL NOT revoke a grant for that request. The system SHALL issue no new tokens.

When `client_id` is a registered public client and the refresh token is unknown, expired, or revoked, the response SHALL be HTTP 400 and the JSON body `{ "error": "invalid_grant" }`. Expiry and refresh-token reuse SHALL still revoke the grant, as they do when the request omits `client_id`.

When `client_id` is a registered public client and the refresh token is valid, the system SHALL return new tokens. The request SHALL NOT need a client secret.

When the request omits `client_id`, a rejected refresh SHALL stay HTTP 401 with the message `Invalid refresh_token`.

#### Scenario: The public client id is unknown

- **GIVEN** a refresh whose `client_id` is not registered
- **AND** the refresh token is also invalid
- **WHEN** the client calls `POST /oauth/token`
- **THEN** the response is HTTP 401 `{ "error": "invalid_client" }`
- **AND** the system does not revoke a grant

#### Scenario: The public client id is unknown and the refresh token is valid

- **GIVEN** a refresh whose `client_id` is not registered
- **AND** the refresh token is valid
- **WHEN** the client calls `POST /oauth/token`
- **THEN** the response is HTTP 401 `{ "error": "invalid_client" }`
- **AND** the system issues no new tokens

#### Scenario: A registered client presents an unknown refresh token

- **GIVEN** a registered public client
- **AND** a refresh token the system does not know
- **WHEN** the client refreshes with that `client_id`
- **THEN** the response is HTTP 400 `{ "error": "invalid_grant" }`

#### Scenario: A registered client presents an expired refresh token

- **GIVEN** a registered public client
- **AND** a refresh token past the absolute or idle limit
- **WHEN** the client refreshes with that `client_id`
- **THEN** the response is HTTP 400 `{ "error": "invalid_grant" }`
- **AND** the system revokes the grant

#### Scenario: A registered client presents a revoked refresh token

- **GIVEN** a registered public client
- **AND** a revoked refresh token
- **WHEN** the client refreshes with that `client_id`
- **THEN** the response is HTTP 400 `{ "error": "invalid_grant" }`

#### Scenario: A registered client presents a rotated refresh token

- **GIVEN** a registered public client
- **AND** a refresh token that this grant already rotated
- **WHEN** the client refreshes with that `client_id`
- **THEN** the response is HTTP 400 `{ "error": "invalid_grant" }`
- **AND** the system revokes the grant

#### Scenario: A registered client refreshes without a client secret

- **GIVEN** a registered public client
- **AND** a valid refresh token
- **WHEN** the client refreshes with that `client_id` and no client secret
- **THEN** the system returns a new access token and a new refresh token

#### Scenario: A refresh that omits the client id

- **GIVEN** a rejected refresh that does not send `client_id`
- **WHEN** the client calls `POST /oauth/token`
- **THEN** the response is HTTP 401 `Invalid refresh_token`

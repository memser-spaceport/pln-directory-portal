# cors Specification

## Purpose

The API accepts a cross-origin browser request only when the `Origin` value is an exact allowed origin for the current environment. The HTTP API and the notifications WebSocket use that same list, with credentials.

## Requirements

### Requirement: Exact origin match

The system SHALL allow a cross-origin request only when the `Origin` header is an exact entry for the current environment. The match SHALL include the scheme, the host and the port. An origin that only contains an allowed domain SHALL be rejected. The system SHALL reject a lookalike host, a host that ends with an allowed name, and a subdomain that the list does not include.

The development list SHALL allow `http://localhost` with any port, `https://os.pl.xyz`, `https://*.os.pl.xyz`, `https://dev.plnetwork.io`, `https://*.dev.plnetwork.io`, `https://*.vercel.app`, and the named dev, staging and UAT hosts. The production list SHALL allow only exact named origins (`https://plnetwork.io`, `https://www.plnetwork.io`, `https://admin.plnetwork.io`, `https://directory.plnetwork.io`, `https://events.plnetwork.io`, `https://irl.plnetwork.io`, `https://protosphere.plnetwork.io`, `https://intelligence-reports.plnetwork.io`, `https://protocol.ai`, `https://www.protocol.ai`, `https://directory.protocol.ai`, `https://os.pl.xyz`, `https://www.os.pl.xyz`, `https://directory.os.pl.xyz`, `https://irl.os.pl.xyz`, `https://ats.os.pl.xyz`, `https://admin.os.pl.xyz`, and `https://app.forestadmin.com`), with no wildcard subdomains on general API routes or WebSockets. Staging and UAT SHALL keep their named hosts under the same exact-origin rule.

### Requirement: Deployed AI App browser routes

In production, the HTTP API SHALL additionally allow single-label, non-reserved `https://<appId>.<AI_APPS_APP_DOMAIN>` origins (default `os.pl.xyz`) only on `POST /v1/ai-apps/track` and `GET`/`HEAD /v1/ai-apps/me` (plus matching `OPTIONS` preflights). All other production API routes, other HTTP methods on those paths, reserved subdomains, and the notifications WebSocket SHALL use only the base exact-origin list.

#### Scenario: Deployed AI App calls track or me in production

- **GIVEN** the environment is production
- **WHEN** a `POST` request comes from `https://my-app.os.pl.xyz` to `/v1/ai-apps/track` or a `GET` request comes to `/v1/ai-apps/me`
- **THEN** `Access-Control-Allow-Origin` is `https://my-app.os.pl.xyz`

#### Scenario: Deployed AI App calls another production API route or disallowed method

- **GIVEN** the environment is production
- **WHEN** a preflight comes from `https://my-app.os.pl.xyz` to `/v1/members` or with `PATCH` to `/v1/ai-apps/me`
- **THEN** the response has no `Access-Control-Allow-Origin` header

#### Scenario: A lookalike origin is rejected

- **GIVEN** the environment is production
- **WHEN** a preflight comes from `https://evil-plnetwork.io.example.com` or `https://plnetwork.io.evil.example`
- **THEN** the response has no `Access-Control-Allow-Origin` header

#### Scenario: A listed production origin is allowed

- **GIVEN** the environment is production
- **WHEN** the origin is `https://www.plnetwork.io`, `https://os.pl.xyz` or `https://directory.os.pl.xyz`
- **THEN** `Access-Control-Allow-Origin` is that origin
- **AND** `Access-Control-Allow-Credentials` is `true`

#### Scenario: A listed development origin is allowed

- **GIVEN** the environment is development
- **WHEN** the origin is `http://localhost:4200`, `https://directoryv2.dev.os.pl.xyz`, `https://foo.dev.plnetwork.io` or `https://preview-name.vercel.app`
- **THEN** `Access-Control-Allow-Origin` is that origin
- **AND** `Access-Control-Allow-Credentials` is `true`

#### Scenario: An unlisted subdomain is rejected

- **GIVEN** the environment is UAT
- **WHEN** the origin is `https://extra.uat.plnetwork.io`
- **THEN** the response has no `Access-Control-Allow-Origin` header

### Requirement: The notifications socket uses the same list

The notifications WebSocket SHALL use the same origin list and the same credentials setting as the HTTP API.

#### Scenario: The socket and the HTTP API share one list

- **WHEN** the API process starts
- **THEN** the notifications gateway CORS origin list is the HTTP API CORS origin list

### Requirement: A request with no Origin header

A request with no `Origin` header SHALL proceed. The response SHALL not include `Access-Control-Allow-Origin`.

#### Scenario: A server request has no Origin

- **WHEN** a request has no `Origin` header
- **THEN** the request proceeds
- **AND** the response has no `Access-Control-Allow-Origin` header

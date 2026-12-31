# response-compression Specification

## Purpose

Large JSON answers of the API travel packed with gzip. Streams, files and answers that can hold a secret go as they are.

## Requirements

### Requirement: Large JSON answers are packed

The API SHALL send a JSON answer of 32 KB or more with `Content-Encoding: gzip` when the request accepts gzip. The text after unpacking SHALL be the same as without packing. Such an answer SHALL have `Accept-Encoding` in `Vary`, also when the client does not accept gzip and gets it plain. The answer to `HEAD`, and a `304`, SHALL have it too.

#### Scenario: A browser asks for a long list

- **GIVEN** a list answer of 90 KB
- **WHEN** a request with `Accept-Encoding: gzip, br` asks for it
- **THEN** the answer has `Content-Encoding: gzip` and the same JSON

#### Scenario: A small answer

- **WHEN** the JSON answer is smaller than 32 KB
- **THEN** it is sent as it is

### Requirement: Streams are not held back

The API SHALL NOT pack an answer that is written in parts (no `Content-Length`): AI search, the LabOS agent, MCP and any `text/event-stream`. Each part SHALL reach the client when it is written.

#### Scenario: An AI answer arrives in parts

- **WHEN** a client that accepts gzip asks AI search a question
- **THEN** the first part arrives before the last one is written, with no `Content-Encoding`

### Requirement: What is never packed

The API SHALL NOT pack files, images, answers that have a `Content-Encoding` already, and answers with `Cache-Control: no-store` or `no-transform`. It SHALL NOT pack answers of routes that can return a token, a key or a sign-in code (`SECRET_SEGMENTS` in `compress-json.middleware.ts`). A new route of that kind SHALL be added to that list.

#### Scenario: A sign-in answer

- **WHEN** a client that accepts gzip exchanges a code at `/v1/auth/token`
- **THEN** the answer has no `Content-Encoding`

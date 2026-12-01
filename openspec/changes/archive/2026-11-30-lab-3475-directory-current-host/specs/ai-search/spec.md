## ADDED Requirements

### Requirement: Directory links use the current host

When `WEB_UI_BASE_URL` is an http(s) URL, the system message of the answer call and of the continuation SHALL name it as the Protocol Labs Directory URL. It SHALL say that the old host `directory.plnetwork.io` is retired, and that every full link to a directory page uses the configured URL (LAB-3475). AI search and the LabOS agent share these calls. Without `WEB_UI_BASE_URL` the system message SHALL stay as it was. The structured tail SHALL NOT change.

#### Scenario: A member asks for directory links

- **GIVEN** `WEB_UI_BASE_URL` is `https://os.pl.xyz`
- **WHEN** a member asks "Show me Protocol labs directory links"
- **THEN** the answer call's system message names `https://os.pl.xyz` as the directory URL and says that `directory.plnetwork.io` is retired

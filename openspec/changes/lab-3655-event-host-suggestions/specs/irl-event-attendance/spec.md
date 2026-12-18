## ADDED Requirements

### Requirement: A picked member host is linked and going

The links and going rows of member hosts SHALL follow the event read's match, saved links included (LAB-3655): a host or co-host linked to a visible member SHALL be linked as `HOST` or `CO_HOST` and marked going while the event is approved, even when the name alone matches nobody. A host linked to a team, or to a hidden member, SHALL link no member.

#### Scenario: A picked namesake

- **GIVEN** two visible members "Alex Kim"
- **WHEN** an approved event is saved with host "Alex Kim" picked as one of them
- **THEN** that member is linked as `HOST` and going, and the other is not

#### Scenario: The linked member is hidden later

- **GIVEN** an event whose host is linked to Jane, and another visible member "Jane Doe"
- **WHEN** Jane is deleted and the event is edited
- **THEN** no member is linked as `HOST`, and nobody is going as host

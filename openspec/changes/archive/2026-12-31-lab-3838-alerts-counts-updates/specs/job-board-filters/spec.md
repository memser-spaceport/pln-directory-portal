## ADDED Requirements

### Requirement: Both forms of a seniority are one level

A role can be stored with the full value of a level ("Senior (L4)") or with its short label ("Senior"). The `seniority` filter SHALL accept either form and SHALL return the roles with both. The facet SHALL have one option per level, the full value, with the sum of both.

#### Scenario: A role with the short label

- **GIVEN** 5 roles with "Senior (L4)" and 2 with "Senior"
- **WHEN** a caller asks for the facets, and then for the list with `seniority=Senior (L4)`
- **THEN** the option "Senior (L4)" has the count 7, and the list has the 7 roles

## ADDED Requirements

### Requirement: PNR-3. Read ones and search in the list

`GET /v1/push-notifications` SHALL accept `readOnly=true` (read notifications only) and `search` (1 to 200 characters after trimming; an empty one is no search), alone or together, and `search` together with `unreadOnly=true`. The search SHALL look through every notification that the member can see, not one page: the title, the description as this member sees it without HTML, and the category label. It SHALL ignore case and SHALL take every character as it is typed, `%` and `_` included.

`total` SHALL count what matches, and `unreadCount` SHALL stay the number of all unread ones. The answer SHALL have `applied: { view, search }`, with `view` `all`, `unread` or `read`. `readOnly=true` with `unreadOnly=true`, and a longer or repeated `search`, SHALL be 400. A call without the new parameters SHALL get the same notifications as before.

#### Scenario: A read update from last month

- **GIVEN** a member with 300 notifications, and a read one with "Filecoin" in its title that is the oldest
- **WHEN** the page asks for `readOnly=true&search=filecoin&limit=50`
- **THEN** the first page has that notification, and `total` is 1

#### Scenario: A percent sign

- **WHEN** a member searches for `50%`
- **THEN** only notifications with the text "50%" come back

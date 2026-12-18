## Why

Polina reviewed the "Update your team" email (LAB-3606) after #3916 was merged and asked for three changes to the to-do card.

## What Changes

- The card title is "Ways to keep {Team}’s profile up to date" instead of "Things you can do".
- The rows are in the order focus areas, Office Hours, deal, events. The rules for when a row shows do not change.
- The row titles are bold (weight 600). Their color and underline stay.

## Capabilities

### Modified Capabilities

- `activation-emails`: the row order, the card title and the bold row titles of "Update your team".

## Impact

- `TEAM_UPDATE_ROWS` has the new order, so the service route's `rows`, the tracked `rows` and the preheader of an email without the views block follow it.
- No schema change, migration or env var.

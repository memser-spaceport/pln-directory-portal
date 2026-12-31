# Remove unused image routes

## Why

The images contract listed routes that no client uses.

## What Changes

- Drop unused image routes from the contract and controller.
- Upload routes stay as they are.

## Capabilities

### Modified Capabilities

- `images`: the contract covers image upload.

## Impact

Upload callers keep the current POST routes.

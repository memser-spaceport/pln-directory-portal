## 1. Contract

- [x] 1.1 `ResponsePLEventContributorsSchema` and the `GET /v1/irl/contributors` route in `contract-pl-events.ts`

## 2. Backend

- [x] 2.1 Region table and place reader (`pl-event-regions.ts`)
- [x] 2.2 Counting, facets, last event and order (`pl-event-contributors.ts`)
- [x] 2.3 Service (four queries) and public controller, registered in `PLEventsModule`

## 3. Tests

- [x] 3.1 Window edge, visibility, distinct counts, gathering rows, focus areas, regions, last event, order
- [x] 3.2 The route reaches its handler
- [x] 3.3 Mutation check of the window, visibility, distinct count, gathering rule and region map

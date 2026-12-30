## 1. Field list

- [x] 1.1 Build once per schema, with a test that every schema in use gives the same fields as a fresh build
- [x] 1.2 A test that a change by one caller does not reach the next

## 2. Liveness

- [x] 2.1 `GET /health/live`, with tests for the database, the cache, the request limit and the log
- [x] 2.2 Deployment guide and spec

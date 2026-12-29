## 1. Cache outage

- [x] 1.1 Fail app cache commands at once while Redis is not connected
- [x] 1.2 Never throw from the cache reset and the Forest Admin reset hook
- [x] 1.3 Fetch a new auth client token when the cache fails
- [x] 1.4 Read member access from the database when the cache fails

## 2. Tests and spec

- [x] 2.1 Cover each point, and pin that sends and resends refuse when the cache fails
- [x] 2.2 Add the app-cache spec

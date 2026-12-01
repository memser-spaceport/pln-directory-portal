## 1. Daily chat limit

- [x] 1.1 Count C1 messages per member and UTC day with Redis INCR, fail open
- [x] 1.2 Return 429 RATE_LIMITED with Retry-After, limit and resetAt before the stream
- [x] 1.3 Add RATE_LIMITED to the contract
- [x] 1.4 Test the 50th and 51st message, the day reset, two members, other routes and a Redis error

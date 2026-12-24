## 1. Backend

- [x] 1.1 A weekly email tells the recorded state and closes the items up to the last scan
- [x] 1.2 The `FAILED` write is tried again and changes only a `CLAIMED` row; after the last try the run tries once more, then keeps it `CLAIMED`
- [x] 1.3 Tests: a late weekly email, an unrecorded change, a scan during the plan, a gap with no scan, a lost commit answer, failing writes, an SES error that may mean it was sent

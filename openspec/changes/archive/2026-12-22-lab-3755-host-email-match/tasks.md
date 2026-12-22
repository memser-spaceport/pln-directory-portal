## 1. Backend

- [x] 1.1 `HostMatcher.matchEmails`: visible members the caller may find, teams by `contactMethod`, exactly one record, a typed name that fits it
- [x] 1.2 The rights of each actor: member, `member.contacts.read`, directory admin, partner key
- [x] 1.3 Store the match per row in `privateDetails`; keep it, look it up again or drop it on an edit
- [x] 1.4 Read order saved link, name of the other kind, email match, name, on reads and in the host links sync

## 2. Tests

- [x] 2.1 Ticket scenarios, name matches an email must not break, which emails count, who may link a member
- [x] 2.2 The same answers for a known and an unknown address (submit, draft and event read, own list, edit, curation API, MCP)
- [x] 2.3 Edits, a record hidden later, partner upsert, batch and patch, MCP `submit_event`
- [x] 2.4 An edit of someone else's event, on every edit route
- [x] 2.5 Mutation check of the rule

## 3. Docs

- [x] 3.1 `docs/EVENTS.md` "Host matches" and who reads host emails; `docs/DATABASE_SCHEMA.md`; `AGENTS.md`

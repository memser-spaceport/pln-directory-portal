## 1. Remove the emails

- [x] 1.1 T2: delete the `viewed-member-email` module, its contract, its kind and its send rule
- [x] 1.2 F2, F3 and F4: delete the service routes, crons, flags, templates, run contracts, kinds and repeat windows
- [x] 1.3 `AppModule` and `.env.example`: drop the modules and the variables

## 2. Keep the rules

- [x] 2.1 F2, F3 and F4 as read-only classes, exported from their modules
- [x] 2.2 Rule tests: every check of F2, F3 and F4, with a mutation check of the main conditions

## 3. Check and document

- [x] 3.1 Compare the routes and crons of `AppModule` before and after; boot the three rule modules
- [x] 3.2 Type check, activation email, F1, M1 and J3 tests, Prettier
- [x] 3.3 `AGENTS.md`; archive this change into `openspec/specs/activation-emails`

## Why

On the lab-3399 env (render-only, 10 real Job Aspirants) J3 matched 37 to 124 "new roles like the ones you viewed" per member, and almost everyone got the same 3 newest cards: a GTM/Marketing-only aspirant got a Go & Rust engineering role first, an Engineering + Design aspirant got "Staff Scientist, Modeling Applications", and "See all new roles" filtered on 5 categories. The match put the signal roles' title, category and department words into one set and accepted any role sharing one word with it ("Engineering" alone matches every engineering role), and the cards were sorted by date only.

Decisions (Dec 3, 2026, user via the LAB-3505 follow-up brief):

- Category gate: a role matches only in a category of the signal roles; no gate when no signal role has a category.
- Title words only, against title words only (For You tokenizer, stoplist and prefix rule; For You itself unchanged).
- Score = distinct signal title words in the role title; keep score 1 or more; order by score, then newest, then uid. Cards are the first 3; {N} counts all.
- A short J3-only list of generic job nouns ("engineer", "manager", ...) counts only for a signal title that has no other word.
- "See all new roles" filters on the matched roles' categories that are signal categories; still none when a matched role has no category.
- Exclusions, topics, copy and send rules unchanged.

## What Changes

- `job-openings-for-you-match.ts`: `jobTokensMatch` (the existing pair rule, now shared by `hasJobTextMatch`) and `countJobTextMatches`. No For You behaviour change.
- `new-roles-email.constants.ts`: `J3_GENERIC_TITLE_STEMS`.
- `new-roles-email.logic.ts`: `signalCategories`, `signalTitleTokens`, the category gate, the title score and ranking in `matchNewRoles`; `boardCategories` takes the signal categories.
- `new-roles-email.ts` / runner: the email gets `signalCategories` for the board link.

## Capabilities

### Modified Capabilities

- `activation-emails`: "J3 New roles for you": matching, ranking and the "See all new roles" filter.

## Impact

- No schema change, no migration, no env var, no contract change.
- Fewer J3 recipients and smaller {N}: a member whose signal roles share no specific title word with any new role in their categories gets no J3.

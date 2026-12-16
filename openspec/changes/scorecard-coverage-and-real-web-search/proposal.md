# Proposal

Ticket: LAB-3642 (Task under Goal LAB-3393). Related: LAB-3567 (rules), LAB-3614 (schedule).

## Why

The inactive-team check did not flag Mosaia because it never scored Mosaia. A run makes at most 50 AI calls, and 1,839 of the 2,125 active teams in prod have no alive signal and no AI score. At 50 a run, the backlog takes about 37 runs, which is about three years on the monthly schedule.

The investigation also found that the AI step does not search the web. Prod uses Claude, and the installed SDK drops the web search tool. Claude answers from the prompt and its training data, yet its summaries say that searches found nothing. Raising the limit alone would send more unresearched scores to admins.

## Findings (prod, read-only, 2026-12-15)

| Question | Answer |
|---|---|
| Which runs happened? | Two: 11 Dec 23:00 UTC and 15 Dec 06:00 UTC. The report on 15 Dec came after the second run. |
| Did the 11 Dec run check Mosaia? | No. A run takes at most 2,000 teams. Mosaia's scorecard row was first created by the 15 Dec run. |
| Did the 15 Dec run check Mosaia? | Only its website. The result was `CONNECTION_ERROR`, first failure in a row. No alive signal, no AI score, so nothing to route. |
| Why was it not AI-scored? | One failure is not yet "suspicious" (two in a row are). Suspicious teams took the 50 calls. |
| Does Affinity cover it? | No. No Affinity company is linked to Mosaia. |
| What evidence exists? | `mosaia.io` serves a self-signed certificate. Behind it is a Softr "App not found" page. PitchBook lists it as "Out of Business" since 2026-09-08; Crunchbase still says "Active". No announcement by the team was found. |
| What do the rules require? | There is no strong evidence, so never an automatic close. A score of 50 or more requires admin review, with the team still `ACTIVE`. |
| Does the AI search the web? | No. The 98 scored teams used 548–985 input tokens each, too few to hold search results. `@ai-sdk/anthropic` 1.2.12 has no case for `anthropic.web_search_20250305`. |

Of the 98 AI-scored teams, 68 have an open review candidate. No team was closed from a scorecard.

## What Changes

- The scorecard's AI step runs a real web search when the provider is Claude.
- A score is stored only when a web search ran. Otherwise the team stays as it was and is retried on a later run.
- Strong evidence must link to a page the search returned, or to the team's own website when our check found shutdown wording there. Any other link makes the evidence weak, so an invented link cannot close a team.
- A status in a company database such as PitchBook is weak evidence, not an official announcement.
- The default limit goes from 50 to 500 AI calls per run. It stays configurable.
- Teams never scored by AI go before teams due for a rescore, so rescoring cannot block the backlog.
- A full run checks every active team, not only the first 2,000.
- The logged cost of a score includes the search fees.
- One-time data step, run by a person: the 98 existing scores are marked for rescoring.

Not changed: score thresholds, the admin review flow, the schedule, and the status of any team in prod.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `team-activity-scorecard`: the AI call limit and order, a real web search as a condition for a score, which links count as strong evidence, and full coverage of active teams in a run.

## Impact

- **Code (web-api)**: `team-activity-scorecard` (AI service, run order, batch size), `team-closure-review/team-closure-config.ts` (default limit), a new shared Claude web search helper, `.env.example`.
- **API, database, back-office**: no changes.
- **Cost**: searches cost $10 per 1,000, at most 4 per team, plus tokens for the results. Six live calls on 2026-12-15 cost about $0.08 each, so about $40 for a 500-team run and $150 for the whole backlog. The dev check confirms the figure on more teams.
- **Admin workload**: many more open review candidates. So far 68 of 98 scored teams reached 50 or more. Nearly all of those had a suspicious website, so the share should be lower for the rest.
- **Until this ships**: keep `TEAM_CLOSURE_AUTO_CONFIRM_ENABLED` off in prod, because evidence links are not checked today.
- **Other features with the same gap**: team enrichment, its judge and member bios use the same search tool setup. With Claude as their provider they do not search either. This needs its own ticket.

## Why

Most rejected summaries on dev have the same three codes: `TIME_NOT_IN_DATA`, `METRIC_OR_AWARD` and `NAME_NOT_IN_SOURCE`. One time that the check cannot tie to an employer gives all three, and at least four different wordings lead there. The log cannot tell which one it was (LAB-3806).

## What Changes

- The log line of a rejected answer has the cause of each refused time in one fixed word, and whether the sentence has the first two words of an employer. No text.

Not changed: which answers pass, the prompt and its version, and the data that is sent.

## Capabilities

### Modified Capabilities

- `candidate-ai-summaries`: CAS-21.

## Impact

- `apps/web-api/src/candidate-ai-summaries/`
- No summary is made again.

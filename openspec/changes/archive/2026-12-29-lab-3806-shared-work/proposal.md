## Why

In the dev check of prompt version 5, 2 of 15 summaries gave shared work to the candidate alone: the CV said "together with" or "with two assistants", the summary did not (LAB-3806).

## What Changes

- Prompt version 6: one more line. Keep who the person did the work with, in role words only, without a name or a number, or leave that work out.

Not changed: the checks on an answer. A check for shared work was only measured.

## Capabilities

### Modified Capabilities

- `candidate-ai-summaries`: CAS-24.

## Impact

- `apps/web-api/src/candidate-ai-summaries/`
- Every candidate with a summary is asked once more, within the limit of 6 calls a day. A shown summary stays until the new one is ready.

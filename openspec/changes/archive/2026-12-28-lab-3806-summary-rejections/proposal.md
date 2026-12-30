## Why

Our own checks rejected 52 of 81 model answers on production (2026-12-23 to 12-28). When every try is rejected, the candidate has no summary. The prompt was written for another model: points came out too long, and right times in slightly other words were rejected (LAB-3806).

## What Changes

- The log line of a rejected answer has all its codes and the lengths of the brief and the points. No text.
- Prompt version 5: points of 6 to 20 words with one or two things about one job, the time word for word next to the employer, the job's own verb and no second one, whole sentences.
- The time check accepts "and" or a comma between years and months, and a time after "after", "formerly", "previously", "tenure of" or in brackets after a title. A hedge, a changed number and the time of another employer are still rejected.
- A point that names only ended employers is rejected with "has" or "have" and a participle ("Has written map tiles at X"), unless it says "previously" or "formerly". The brief and points with both kinds of employer are not read for this.

Not changed: the limits of 20 to 180 characters, the verb check, the model, and the second question, which does not tell the model what was wrong.

## Capabilities

### Modified Capabilities

- `candidate-ai-summaries`: CAS-7, CAS-21, CAS-22, CAS-23, CAS-24.

## Impact

- `apps/web-api/src/candidate-ai-summaries/`
- Every candidate with a summary is asked once more, within the limit of 6 calls a day. A shown summary stays until the new one is ready.

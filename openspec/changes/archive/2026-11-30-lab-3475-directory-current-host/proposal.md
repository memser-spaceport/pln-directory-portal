## Why

Asked for Protocol Labs Directory links, the LabOS agent answered with `directory.plnetwork.io`. That is the old host; the directory is now at https://os.pl.xyz (LAB-3475). The old host is not in the web-api code. It comes from the model's own knowledge and from web search results.

## What Changes

- The system message of the answer call and the continuation names the directory URL from `WEB_UI_BASE_URL`. It says that `directory.plnetwork.io` is retired and that full directory links use the current URL.
- Without `WEB_UI_BASE_URL` the prompts do not change.

## Capabilities

### Modified Capabilities

- `ai-search`: a directory links rule in the shared answer prompts. The LabOS agent uses the same prompts.

## Impact

- `apps/web-api/src/utils/ai-prompts.ts` (`directorySitePrompt`) and `husky/husky-ai.service.ts` (`withAnswerInstructions`).
- There is no API or schema change. The structured tail prompt does not change.

## MODIFIED Requirements

### Requirement: The enrichment job uses public sources only

The job SHALL run at 03:00 UTC on the 1st and 15th of each month unless `TEAM_FUNDING_ENRICHMENT_CRON` overrides that schedule. Extract SHALL use the Anthropic provider with `claude-sonnet-5-6`. Extract SHALL NOT follow `AI_PROVIDER` or `CLAUDE_MODEL`.

#### Scenario: Extract uses Sonnet 5.6

- **WHEN** the job extracts facts from public pages
- **THEN** the model call uses provider `anthropic` and model `claude-sonnet-5-6`

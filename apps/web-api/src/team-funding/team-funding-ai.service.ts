import { Injectable, Logger } from '@nestjs/common';
import { generateObject, LanguageModel } from 'ai';
import { z } from 'zod';
import { AiProviderService } from '../shared/ai-provider.service';
import { ExtractedInvestment, ExtractedRound } from './team-funding-verification';
import { FetchedPage } from './team-funding-fetch';
import { TEAM_FUNDING_MODEL_OPTIONS } from './team-funding.constants';

const ExtractSchema = z.object({
  rounds: z.array(
    z.object({
      status: z.enum(['OPEN', 'CLOSED']),
      stage: z.string().nullable(),
      announcedAt: z.string().nullable(),
      amountUsd: z.number().nullable(),
      sourceUrl: z.string(),
      sourceName: z.string(),
      investorNames: z.array(z.string()),
    })
  ),
  investments: z.array(
    z.object({
      backedTeamName: z.string(),
      announcedAt: z.string().nullable(),
      amountUsd: z.number().nullable(),
      sourceUrl: z.string(),
      sourceName: z.string(),
    })
  ),
});

@Injectable()
export class TeamFundingAiService {
  private readonly logger = new Logger(TeamFundingAiService.name);

  constructor(private readonly aiProvider: AiProviderService) {}

  async extract(input: {
    teamName: string;
    isFund: boolean;
    pages: FetchedPage[];
  }): Promise<{ rounds: ExtractedRound[]; investments: ExtractedInvestment[] }> {
    if (input.pages.length === 0) {
      return { rounds: [], investments: [] };
    }

    const pages = input.pages
      .map((page, index) => `SOURCE ${index + 1}\nurl: ${page.url}\nname: ${page.sourceName}\ntext:\n${page.text}`)
      .join('\n\n');

    try {
      const { object } = await generateObject({
        model: withoutTemperature(this.aiProvider.getResponsesModel(undefined, TEAM_FUNDING_MODEL_OPTIONS)),
        schema: ExtractSchema,
        prompt: `Extract only public fundraising facts for the team "${input.teamName}".
The team ${input.isFund ? 'is' : 'is not'} a fund.

Rules:
- Return a fact only when a public sourceUrl in the pages below states it.
- Drop any fact without a sourceUrl from those pages.
- Do not invent amount, stage, date, or investor names. Use null when the page does not state the value.
- OPEN means a public page says the team is raising now.
- CLOSED means a completed round with a date.
- For a fund, list backed companies from a public portfolio page.
- Ignore newsletters, grants, and product notes.

Pages:
${pages}`,
      });
      return {
        rounds: object.rounds,
        investments: input.isFund ? object.investments : [],
      };
    } catch (error) {
      this.logger.warn(
        `Team funding extract failed for ${input.teamName}: ${error instanceof Error ? error.message : error}`
      );
      throw error;
    }
  }
}

/** `generateObject` sends `temperature: 0` when none is given, and Gemini's newer models no longer take one. */
function withoutTemperature(model: LanguageModel): LanguageModel {
  return Object.create(model, {
    doGenerate: {
      value: (options: Parameters<LanguageModel['doGenerate']>[0]) =>
        model.doGenerate({ ...options, temperature: undefined }),
    },
  }) as LanguageModel;
}

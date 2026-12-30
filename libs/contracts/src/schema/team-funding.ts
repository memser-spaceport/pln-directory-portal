import { z } from 'zod';

export const TeamFundingRoundStatusSchema = z.enum(['OPEN', 'CLOSED']);

export const TeamFundingRoundSchema = z.object({
  uid: z.string(),
  status: TeamFundingRoundStatusSchema,
  stage: z.string().nullable(),
  announcedAt: z.string().nullable(),
  amountUsd: z.number().nullable(),
  sourceUrl: z.string(),
  sourceName: z.string(),
  newsItemUid: z.string().nullable(),
  investorNames: z.array(z.string()),
  lastCheckedAt: z.string(),
});

export const TeamFundingResponseSchema = z.object({
  isOpen: z.boolean(),
  isRecent: z.boolean(),
  rounds: z.array(TeamFundingRoundSchema),
});

export const FundInvestmentSchema = z.object({
  uid: z.string(),
  backedTeamUid: z.string().nullable(),
  backedTeamName: z.string(),
  roundUid: z.string().nullable(),
  announcedAt: z.string().nullable(),
  amountUsd: z.number().nullable(),
  sourceUrl: z.string(),
  sourceName: z.string(),
  lastCheckedAt: z.string(),
});

export const TeamInvestmentsQueryParams = z.object({
  page: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(1))
    .optional()
    .default(1),
  limit: z
    .preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(1).max(100))
    .optional()
    .default(20),
});

export const TeamInvestmentsResponseSchema = z.object({
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  items: z.array(FundInvestmentSchema),
});

export type TeamFundingRound = z.infer<typeof TeamFundingRoundSchema>;
export type TeamFundingResponse = z.infer<typeof TeamFundingResponseSchema>;
export type FundInvestment = z.infer<typeof FundInvestmentSchema>;
export type TeamInvestmentsQuery = z.infer<typeof TeamInvestmentsQueryParams>;
export type TeamInvestmentsResponse = z.infer<typeof TeamInvestmentsResponseSchema>;

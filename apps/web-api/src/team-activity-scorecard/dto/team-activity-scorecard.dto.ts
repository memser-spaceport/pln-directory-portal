import { z } from 'zod';
import { createZodDto } from '@abitia/zod-dto';

const intParam = (schema: z.ZodNumber, fallback: number) =>
  z.preprocess((value) => (value === undefined || value === '' ? fallback : Number(value)), schema.int());

export const ListScorecardsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  minScore: z.preprocess(
    (value) => (value === undefined || value === '' ? undefined : Number(value)),
    z.number().int().min(0).max(100).optional()
  ),
  sort: z.enum(['score', 'checkedAt']).optional().default('score'),
  page: intParam(z.number().min(1), 1),
  pageSize: intParam(z.number().min(1).max(100), 20),
});
export class ListScorecardsQueryDto extends createZodDto(ListScorecardsQuerySchema) {}
/** What ZodValidationPipe hands the handler: defaults applied. */
export type ListScorecardsQuery = z.output<typeof ListScorecardsQuerySchema>;

export const RunScorecardBodySchema = z.object({
  teamUid: z.string().min(1).max(100).optional(),
});
export class RunScorecardBodyDto extends createZodDto(RunScorecardBodySchema) {}

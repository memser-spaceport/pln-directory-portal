import { z } from 'zod';
import { createZodDto } from '@abitia/zod-dto';
import { TeamClosureCandidateSource, TeamClosureCandidateState } from '@prisma/client';

const intParam = (schema: z.ZodNumber, fallback: number) =>
  z.preprocess((value) => (value === undefined || value === '' ? fallback : Number(value)), schema.int());
const optionalIntParam = (schema: z.ZodNumber) =>
  z.preprocess((value) => (value === undefined || value === '' ? undefined : Number(value)), schema.int().optional());

export const ListClosureCandidatesQuerySchema = z.object({
  state: z.nativeEnum(TeamClosureCandidateState).optional().default(TeamClosureCandidateState.OPEN),
  source: z.nativeEnum(TeamClosureCandidateSource).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(['detectedAt', 'score', 'priority']).optional().default('detectedAt'),
  /** One team priority: 1 is the most important, 99 the least. */
  priority: optionalIntParam(z.number().min(1).max(99)),
  page: intParam(z.number().min(1), 1),
  pageSize: intParam(z.number().min(1).max(100), 20),
});
export class ListClosureCandidatesQueryDto extends createZodDto(ListClosureCandidatesQuerySchema) {}
/** What ZodValidationPipe hands the handler: defaults applied. */
export type ListClosureCandidatesQuery = z.output<typeof ListClosureCandidatesQuerySchema>;

export const DismissClosureCandidateBodySchema = z.object({
  note: z.string().max(500).optional(),
});
export class DismissClosureCandidateBodyDto extends createZodDto(DismissClosureCandidateBodySchema) {}

export const ReactivateClosureCandidateBodySchema = z.object({
  note: z.string().max(500).optional(),
});
export class ReactivateClosureCandidateBodyDto extends createZodDto(ReactivateClosureCandidateBodySchema) {}

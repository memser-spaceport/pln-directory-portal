import { z } from 'zod';
import { createZodDto } from '@abitia/zod-dto';
import { ProjectStatus } from '@prisma/client';

const intParam = (schema: z.ZodNumber, fallback: number) =>
  z.preprocess((value) => (value === undefined || value === '' ? fallback : Number(value)), schema.int());

export const PROJECT_ACTIVITY_VIEWS = ['needs_review', 'active', 'inactive', 'unclassified', 'all'] as const;
export type ProjectActivityView = typeof PROJECT_ACTIVITY_VIEWS[number];

export const ListProjectActivityQuerySchema = z.object({
  view: z.enum(PROJECT_ACTIVITY_VIEWS).optional().default('needs_review'),
  q: z.string().trim().max(200).optional(),
  page: intParam(z.number().min(1), 1),
  pageSize: intParam(z.number().min(1).max(100), 20),
});
export class ListProjectActivityQueryDto extends createZodDto(ListProjectActivityQuerySchema) {}
/** What ZodValidationPipe hands the handler: defaults applied. */
export type ListProjectActivityQuery = z.output<typeof ListProjectActivityQuerySchema>;

export const ProjectActivityDecisionBodySchema = z.object({
  status: z.nativeEnum(ProjectStatus),
  note: z.string().trim().max(500).optional(),
});
export class ProjectActivityDecisionBodyDto extends createZodDto(ProjectActivityDecisionBodySchema) {}
export type ProjectActivityDecision = z.output<typeof ProjectActivityDecisionBodySchema>;

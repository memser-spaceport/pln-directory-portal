import { z } from 'zod';
import { createZodDto } from '@abitia/zod-dto';

const intParam = (schema: z.ZodNumber, fallback: number) =>
  z.preprocess((value) => (value === undefined || value === '' ? fallback : Number(value)), schema.int());

/** Matches the crawler's freshness window (STALE_JOB_MAX_AGE_DAYS default). */
export const UNREADABLE_BOARD_DAYS = 28;

export const ListUnreadableBoardsQuerySchema = z.object({
  days: intParam(z.number().min(1).max(365), UNREADABLE_BOARD_DAYS),
  page: intParam(z.number().min(1), 1),
  pageSize: intParam(z.number().min(1).max(100), 50),
});
export class ListUnreadableBoardsQueryDto extends createZodDto(ListUnreadableBoardsQuerySchema) {}
export type ListUnreadableBoardsQuery = z.output<typeof ListUnreadableBoardsQuerySchema>;

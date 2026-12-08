import { z } from 'zod';
import { createZodDto } from '@abitia/zod-dto';
import { QueryParams } from './query-params';
import { ResponseTeamSchema } from './team';
import { ResponseProjectSchema } from './project';
import { ResponseMemberSchema } from './member';

export const AskStatusEnum = z.enum(['OPEN', 'CLOSED']);

export const AskSchema = z.object({
  id: z.number().int(),
  uid: z.string(),
  title: z.string(),
  description: z.string(),
  tags: z.any(),
  teamUid: z.string().nullable(),
  projectUid: z.string().nullable(),
  status: AskStatusEnum,
  closedAt: z.date().nullable(),
  closedReason: z.string().nullable(),
  closedComment: z.string().nullable(),
  closedByUid: z.string().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const ResponseAskSchema = AskSchema.omit({ id: true }).strict();

export const ResponseAskSchemaWithRelationsSchema = ResponseAskSchema.extend({
  team: z.lazy(() => ResponseTeamSchema).optional(),
  project: z.lazy(() => ResponseProjectSchema).optional(),
  closedBy: z.lazy(() => ResponseMemberSchema).optional(),
});

export const AskRelationalFields = ResponseAskSchemaWithRelationsSchema.pick({
  team: true,
  project: true,
  closedBy: true,
}).strip();

export const AskQueryableFields = ResponseAskSchema.keyof();

export const AskQueryParams = QueryParams({
  queryableFields: AskQueryableFields,
  relationalFields: AskRelationalFields,
});

export class ResponseAskDto extends createZodDto(ResponseAskSchema) {}
export class ResponseAskWithRelationsDto extends createZodDto(ResponseAskSchemaWithRelationsSchema) {}

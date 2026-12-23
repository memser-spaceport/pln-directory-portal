import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { CreateMemberFeedbackSchema, CreateMemberInteractionSchema } from 'libs/contracts/src/schema';

/** The fields an interaction body may set. The source member is always the signed-in member. */
export const InteractionBodySchema = CreateMemberInteractionSchema.pick({
  type: true,
  data: true,
  targetMemberUid: true,
}).extend({
  hasFollowUp: z.boolean().optional(),
  // A nullable column that the shared schema only marks optional.
  targetMemberUid: z.string().nullish(),
});

/** The fields a feedback body may set. The follow-up comes from the path and the creator is the signed-in member. */
export const FeedbackBodySchema = CreateMemberFeedbackSchema.pick({
  type: true,
  data: true,
  rating: true,
  comments: true,
  response: true,
}).extend({
  rating: z.number().int().nullish(),
  comments: z.string().array().nullish(),
});

export const CheckLinkBodySchema = z.object({ link: z.string().nullish() });

/** Checks a request body and returns only the fields of `schema`. */
export function parseOfficeHoursBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ');
    throw new BadRequestException(`Input validation failed: ${message}`);
  }
  return parsed.data;
}

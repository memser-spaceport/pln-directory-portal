import { createZodDto } from '@abitia/zod-dto';
import { z } from 'zod';

/** Caps bound the model spend one anonymous request can cause (the route is reachable without a login). */
export const HuskyChatSchema = z.object({
  question: z.string().max(2000),
  name: z.string().max(8000).optional(),
  chatSummary: z
    .object({
      user: z.string().max(8000),
      system: z
        .string()
        .max(24000)
        .nullable()
        .optional()
        .transform((value) => value ?? ''),
      sources: z
        .array(z.string().max(8000).nullable())
        .max(20)
        .transform((values) => values.filter((value): value is string => typeof value === 'string'))
        .optional(),
      followUpQuestions: z.array(z.string().max(8000)).max(20).optional(),
      actions: z
        .array(
          z.object({
            name: z.string().max(8000),
            directoryLink: z.string().max(8000),
            type: z.string().max(8000),
          })
        )
        .max(20)
        .optional(),
      threadId: z.string().max(8000),
      chatId: z.string().max(8000),
    })
    .optional(),
  threadId: z.string().max(8000),
  chatId: z.string().max(8000),
});

export const HuskyFeedbackSchema = z.object({
  prompt: z.string(),
  response: z.string(),
  rating: z.number(),
  comment: z.string(),
  // Optional while frontends that send neither are still live; with them one vote per answer is kept.
  threadId: z.string().optional(),
  questionId: z.string().optional(),
  reasons: z.array(z.string()).optional(),
  name: z.string().optional(),
  team: z.string().optional(),
  directoryId: z.string().optional(),
  email: z.string().email().optional(),
});

export const HuskySourceRefSchema = z.object({
  index: z.number().int().positive(),
  title: z.string(),
  /**
   * `web`: a page that the searchWeb tool found on the public web (externalUrl, no directoryLink).
   * `external`: a URL the model cited that no tool returned.
   */
  type: z.enum([
    'team',
    'member',
    'news',
    'job',
    'project',
    'event',
    'forum',
    'investor',
    'warm_intro',
    'web',
    'external',
  ]),
  directoryLink: z.string().optional(),
  externalUrl: z.string().optional(),
});

export type HuskySourceRef = z.infer<typeof HuskySourceRefSchema>;

/** Passed to streamObject. sourceRefs are built in code and are not part of this schema. */
export const HuskyResponseContextSchema = z.object({
  followUpQuestions: z.array(z.string()),
  sources: z.array(z.string()),
  actions: z.array(
    z.object({
      name: z.string(),
      directoryLink: z.string(),
      type: z.string(),
    })
  ),
});

export const HuskyResponseSchema = z.object({
  content: z.string(),
  followUpQuestions: z.array(z.string()),
  sources: z.array(z.string()),
  sourceRefs: z.array(HuskySourceRefSchema).optional(),
  actions: z.array(
    z.object({
      name: z.string(),
      directoryLink: z.string(),
      type: z.string(),
    })
  ),
});

export type HuskyChatInterface = z.infer<typeof HuskyChatSchema>;
export class HuskyChatDto extends createZodDto(HuskyChatSchema) {}
export class HuskyFeedbackDto extends createZodDto(HuskyFeedbackSchema) {}

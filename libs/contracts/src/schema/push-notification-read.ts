import { z } from 'zod';

/** `POST /v1/push-notifications/read` (LAB-3834). A leaf module (only `zod`). The controller `safeParse`s the body. */
export const MAX_NOTIFICATIONS_PER_READ = 200;

export const ReadNotificationsBodySchema = z
  .object({ uids: z.array(z.string().min(1)).min(1).max(MAX_NOTIFICATIONS_PER_READ) })
  .strict();
export type ReadNotificationsBody = z.infer<typeof ReadNotificationsBodySchema>;

/** The sent ids that belong to the member and are read now, those that were read before included. */
export type ReadNotificationsResponse = { uids: string[] };

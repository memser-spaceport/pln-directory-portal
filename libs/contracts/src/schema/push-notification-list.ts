import { z } from 'zod';

/** The new parameters of `GET /v1/push-notifications` (LAB-3838). A leaf module (only `zod`). */
export const MAX_NOTIFICATION_SEARCH_LENGTH = 200;

/** As before LAB-3838: only the text `true` turns a flag on. */
const flag = z.unknown().transform((value) => value === 'true');

export const ListNotificationsQuerySchema = z
  .object({
    unreadOnly: flag,
    readOnly: flag,
    search: z.string().trim().max(MAX_NOTIFICATION_SEARCH_LENGTH).default(''),
  })
  .refine((query) => !(query.unreadOnly && query.readOnly));

export type NotificationView = 'all' | 'unread' | 'read';

/** What the answer was filtered by. An API without LAB-3838 does not send it. */
export type AppliedNotificationFilters = { view: NotificationView; search: string };

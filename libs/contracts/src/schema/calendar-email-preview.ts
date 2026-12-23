import { z } from 'zod';

/**
 * `POST v1/service/calendar-emails/preview` (LAB-3751): the calendar emails some members would get, rendered, for QA on
 * feature envs. Sends and writes nothing. A leaf module (only `zod`) so Jest can load it; the route is a plain Nest
 * controller method that `safeParse`s and answers 400 itself.
 */

/** A date and time with its offset: a bare date or a local time would mean another moment on another server. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export const CalendarEmailPreviewRequestSchema = z
  .object({
    memberUids: z.array(z.string().trim().min(1)).min(1).max(20),
    /** Plan as of this time (`2027-01-11T13:05:00Z`), e.g. the member's next Monday 08:05. Default: now. */
    at: z
      .string()
      .refine((value) => ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)))
      .optional(),
  })
  // A misspelled key is a 400, not a preview of now.
  .strict();
export type CalendarEmailPreviewRequest = z.infer<typeof CalendarEmailPreviewRequestSchema>;

export const CalendarEmailPreviewResponseSchema = z.object({
  /** Right-away emails first, then combined, then weekly. A member with nothing to get is not in it. */
  emails: z.array(
    z.object({
      memberUid: z.string(),
      /** `instant`: S1 or S2. `combined`: held ones. `weekly`: S3. */
      kind: z.enum(['instant', 'combined', 'weekly']),
      /** The key a real send would claim. */
      sendKey: z.string(),
      subject: z.string(),
      preheader: z.string(),
      html: z.string(),
      text: z.string(),
    })
  ),
  /** Events past the member's right-away emails of the day: a real run would hold them for the next combined email. */
  held: z.array(z.object({ memberUid: z.string(), eventUid: z.string() })),
});
export type CalendarEmailPreviewResponse = z.infer<typeof CalendarEmailPreviewResponseSchema>;

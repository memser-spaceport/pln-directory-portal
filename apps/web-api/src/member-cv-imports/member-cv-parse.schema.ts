import { z } from 'zod';

/**
 * What the model must return. Every field is required, and a text the CV does not have is `null`: with a `.default()`
 * a field leaves the `required` list of the schema that the model gets, so the model may leave out the jobs, and an
 * answer without them reads as a CV without jobs (LAB-3782).
 */
export const CvParseLlmExperienceSchema = z.object({
  title: z.string().nullable(),
  company: z.string().nullable(),
  description: z.string().nullable(),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  isCurrent: z.boolean(),
  location: z.string().nullable(),
});

export const CvParseLlmProfileSchema = z.object({
  role: z.string().nullable(),
  location: z.string().nullable(),
  skills: z.array(z.string()),
  experiences: z.array(CvParseLlmExperienceSchema),
});

export type CvParseLlmProfile = z.infer<typeof CvParseLlmProfileSchema>;

export const CV_PARSE_SYSTEM_PROMPT = `You extract structured profile data from a CV / résumé.

CRITICAL:
- Use only information present in the document. Never invent roles, companies, dates, skills, or locations.
- Always return every field. If a value is missing in the document, return null for it (or [] for lists).
- experiences holds every job in the document, also a job with no description or no dates. Return [] only when the document has no jobs.
- Dates must be YYYY-MM ("Oct 2021" is 2021-10). If the month is unknown, return null for startDate (do not guess a month). Year-only dates are null.
- If the role is current / "present", set isCurrent to true and endDate to null.
- Skills are short professional skill titles, not soft-skill slogans.
- description is HTML for a rich-text field: wrap each paragraph in <p>. Do not add commentary.

Return a single JSON object matching the schema.`;

/** Added to the second read: the same prompt at temperature 0 would mostly give the same answer. */
export const CV_PARSE_SECOND_READ_PROMPT = `An earlier read of this CV returned no complete job. Read the text again from start to end and look for each job: a title, an employer and dates, in any order, layout or language. If the document really has no jobs, return [] for experiences. Do not invent one.`;

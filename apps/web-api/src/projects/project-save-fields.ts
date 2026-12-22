import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { CreateProjectDto, UpdateProjectDto } from 'libs/contracts/src/schema/project';

/** The project's own columns a save may set. No other column is part of a create or update body. */
export const PROJECT_SAVE_FIELDS = [
  'name',
  'tagline',
  'description',
  'readMe',
  'contactEmail',
  'lookingForFunding',
  'projectLinks',
  'kpis',
  'tags',
  'osoProjectName',
  'logoUid',
  'maintainingTeamUid',
] as const;
type ProjectSaveField = typeof PROJECT_SAVE_FIELDS[number];

/**
 * Pages send these back as stored, and older rows do not always match the schema. A value that does not match is left
 * out of the save instead of failing it.
 */
const LEFT_OUT_WHEN_INVALID = ['contactEmail', 'projectLinks', 'kpis'];

const UidRefsSchema = z.object({ uid: z.string() }).array().nullish();

/** Lists the service turns into relations. It reads uids only, so a name or title next to them is not needed. */
const RELATION_LISTS = {
  contributingTeams: UidRefsSchema,
  focusAreas: UidRefsSchema,
  contributions: z
    .object({
      uid: z.string().nullish(),
      memberUid: z.string().nullish(),
      isDeleted: z.boolean().nullish(),
    })
    .refine(({ uid, memberUid }) => uid || memberUid, { message: 'uid or memberUid is required' })
    .array()
    .nullish(),
};

const saveSchema = (dto: typeof CreateProjectDto | typeof UpdateProjectDto) =>
  (dto.zodSchema as z.AnyZodObject)
    .pick(Object.fromEntries(PROJECT_SAVE_FIELDS.map((field) => [field, true])))
    // Nullable columns that the shared schema only marks optional.
    .extend({ readMe: z.string().nullish(), osoProjectName: z.string().nullish(), ...RELATION_LISTS });

/** Checks a create or update body and returns only the fields a save reads. */
export function parseProjectBody(dto: typeof CreateProjectDto | typeof UpdateProjectDto, body: object) {
  const schema = saveSchema(dto);
  // The project form sends an empty string for a cleared email.
  const input: object =
    (body as { contactEmail?: unknown })?.contactEmail === '' ? { ...body, contactEmail: null } : body;
  let parsed = schema.safeParse(input);
  if (!parsed.success) {
    const leftOut = new Set(parsed.error.issues.map(({ path }) => String(path[0])));
    const rest = Object.entries(input ?? {}).filter(
      ([field]) => !(leftOut.has(field) && LEFT_OUT_WHEN_INVALID.includes(field))
    );
    parsed = schema.safeParse(Object.fromEntries(rest));
  }
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ');
    throw new BadRequestException(`Input validation failed: ${message}`);
  }
  return parsed.data;
}

/** The project's own columns out of `project`, and nothing else. */
export function pickProjectFields<T extends object>(project: T): Pick<T, Extract<keyof T, ProjectSaveField>> {
  const fields: readonly string[] = PROJECT_SAVE_FIELDS;
  return Object.fromEntries(
    Object.entries(project).filter(([field, value]) => fields.includes(field) && value !== undefined)
  ) as Pick<T, Extract<keyof T, ProjectSaveField>>;
}

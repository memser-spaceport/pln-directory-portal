import { createZodDto } from '@abitia/zod-dto';
import { z } from 'zod';
import { AI_APPS_MAX_TAGS_PER_APP, AI_APPS_TAG_SLUGS } from '../ai-apps-tags';

/** Tag slugs from the controlled vocabulary; duplicates collapse, order is kept. */
export const AiAppTagsSchema = z
  .array(z.enum(AI_APPS_TAG_SLUGS))
  .max(AI_APPS_MAX_TAGS_PER_APP)
  .transform((tags) => Array.from(new Set(tags)));

/**
 * Multipart delivers `tags` as a string: accept a JSON array (`["a","b"]`) or a
 * comma-separated list (`a,b`). Empty string = field omitted.
 */
export function parseMultipartStringList(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Shape of an uploaded public-paths list; the pattern rules (400 with
 * `invalidPatterns`) are applied by the service before anything is stored.
 */
const UploadedPublicPathsSchema = z.array(z.string().max(500)).max(100);

/** Database engines the Deployment Orchestrator can provision on request. */
export const AI_APPS_SUPPORTED_DATABASE_TYPES = ['postgres'] as const;

/**
 * Opt-in database provisioning. The app never generates credentials or
 * creates the database itself — sending this just asks the Deployment
 * Orchestrator to provision one and inject the connection env vars into the
 * runtime. A member who wants their own database instead skips this field
 * entirely and supplies their connection string as a regular runtime secret
 * (see the draft flow's `requiredEnvVars`).
 */
export const DatabaseConfigSchema = z.object({
  enabled: z.literal(true),
  type: z.enum(AI_APPS_SUPPORTED_DATABASE_TYPES),
});

/**
 * Multipart form fields posted by the member's AI agent to `/v1/ai-apps/deploy`
 * alongside the app ZIP file. App metadata (name/description) is parsed from
 * here — apps are lazy-created on first deploy, there is no separate
 * registration step. The S3 key is derived server-side from appId + deploymentId.
 */
export const DeployAppSchema = z.object({
  appId: z
    .string()
    .min(1)
    .max(55)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'appId must be lowercase letters, numbers and hyphens')
    // The app host label is the appId (+ "-preview"), cut to 63 characters with trailing hyphens stripped. These
    // rules keep the label equal to the appId, so two appIds can never share a host or release.
    .regex(/[a-z0-9]$/, 'appId must not end with a hyphen')
    .refine((value) => !value.endsWith('-preview'), 'appId must not end with -preview'),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  deploymentId: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/, 'deploymentId must be alphanumeric and hyphens'),
  /**
   * Deploy target. Omitted means prod. `dev` is accepted as the old name for preview.
   * A deployment key still rejects a target that doesn't match the key.
   */
  environment: z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const raw = value.trim().toLowerCase();
    if (!raw) return undefined;
    return raw === 'dev' ? 'preview' : raw;
  }, z.enum(['prod', 'preview']).optional()),
  /**
   * Starter-kit version the agent deployed with (from `pln-app.config.json`,
   * sent by kits ≥1.4). Optional so older kits keep working; stored on the app
   * for debugging.
   */
  kitVersion: z
    .string()
    .max(20)
    .regex(/^\d+(\.\d+){0,2}$/, 'kitVersion must look like 1.4 or 1.4.1')
    .optional(),
  /**
   * Model the agent reports running on (e.g. "claude-sonnet-4-5", "gpt-5").
   * Free-form, self-reported, optional — stored for debugging. The agent's
   * TOOL name isn't sent here; it comes from the connect session's clientName.
   */
  agentModel: z.string().trim().min(1).max(100).optional(),
  /**
   * Tags from the controlled vocabulary (see `ai-apps-tags.ts`). Applied on the
   * first upload; on later uploads only when the app has no tags yet, so the
   * creator's manual edits survive redeploys.
   */
  tags: z.preprocess(parseMultipartStringList, AiAppTagsSchema.optional()),
  /**
   * Public path patterns (e.g. `["/api/*"]`) served without LabOS auth, as a
   * JSON array or comma-separated list. Sent → replaces the app's list (`[]`
   * clears it); absent or empty string → the stored list is kept.
   */
  publicPaths: z.preprocess(parseMultipartStringList, UploadedPublicPathsSchema.optional()),
  /**
   * Who may open the app: `OPEN` (all PL Infra members) or `PRIVATE` (the owner,
   * directory admins, and members whitelisted in LabOS). Case-insensitive.
   * Sent → replaces the app's mode; absent or empty string → new apps start
   * `OPEN` and existing apps keep theirs, so LabOS edits survive redeploys.
   */
  access: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().toUpperCase() || undefined : value),
    z.enum(['OPEN', 'PRIVATE']).optional()
  ),
  /**
   * Opt-in database provisioning request, e.g. `{"enabled":true,"type":"postgres"}`.
   * Multipart delivers it as a JSON string; absent entirely when the member
   * brought their own database (or hasn't been asked yet).
   */
  database: z.preprocess((value) => {
    if (typeof value !== 'string') {
      return value;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }, DatabaseConfigSchema.optional()),
});

export class DeployAppDto extends createZodDto(DeployAppSchema) {}

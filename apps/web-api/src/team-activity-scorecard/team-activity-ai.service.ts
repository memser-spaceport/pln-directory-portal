import { Injectable, Logger } from '@nestjs/common';
import { generateText } from 'ai';
import { AiProviderService } from '../shared/ai-provider.service';
import { buildUsageEntry, formatUsageLog } from '../team-enrichment/team-enrichment-cost';
import { AIUsageEntry } from '../team-enrichment/team-enrichment.types';
import { TeamEnrichmentScrapingDogService } from '../team-enrichment/team-enrichment-scrapingdog.service';
import {
  ACTIVITY_EVIDENCE_KINDS,
  ActivityEvidenceItem,
  ActivityEvidenceKind,
  qualifiesAsStrong,
} from '../team-closure-review/team-activity-routing';
import { SUSPICIOUS_OUTCOMES, WebsiteProbeResult } from './website-probe';

export const TEAM_ACTIVITY_PROVIDER_ENV_VAR = 'TEAM_ACTIVITY_AI_PROVIDER';
const MAX_EVIDENCE_ITEMS = 8;
const MAX_QUOTE_CHARS = 300;
const MAX_SUMMARY_CHARS = 600;

export const TEAM_ACTIVITY_SYSTEM_PROMPT = `You assess whether a company or project ("team") has stopped operating.
Search the web for current evidence about the team. Prefer the team's own website, blog, X/Twitter and LinkedIn,
then reputable news. Judge only what you can find; do not guess.

Return ONLY a JSON object, no prose:
{
  "probabilityInactive": <integer 0-100: the chance the team no longer operates>,
  "summary": "<one or two sentences explaining the score>",
  "evidence": [
    {
      "kind": "OFFICIAL_ANNOUNCEMENT | ACQUISITION_PRODUCT_DISCONTINUED | ACQUISITION_OPERATING | NEWS_REPORT | WEBSITE_DOWN | PARKED_DOMAIN | SOCIAL_DORMANT | LINKEDIN_INACTIVE | OTHER",
      "strength": "STRONG | WEAK",
      "url": "<source URL or null>",
      "date": "<YYYY-MM-DD or null>",
      "quote": "<short quote from the source or null>"
    }
  ]
}

Rules:
- STRONG is only for: an official announcement by the team that it shut down, closed, ceased operations or sunset
  its product (OFFICIAL_ANNOUNCEMENT); or an acquisition after which the team's product no longer runs on its own
  (ACQUISITION_PRODUCT_DISCONTINUED). A STRONG item must have the source URL.
- An acquisition where the product keeps running under its own name is ACQUISITION_OPERATING and WEAK. It is not a closure.
- An unreachable or parked website, a dormant social account, or a LinkedIn page that says inactive is WEAK.
- Recent activity (new posts, releases, hiring, news in the last six months) lowers the score.
- If you find nothing either way, give a moderate score (around 30-50) and say so in the summary.
- "date" is the date the source itself shows (post, article, announcement). For an item that comes only from our
  website check or LinkedIn scrape, leave the URL null and use today's date from the request. If the source shows
  no date, use null. Never guess a date.
- Never invent URLs.`;

export type TeamActivityAiInput = {
  name: string;
  website: string | null;
  linkedinHandler: string | null;
  twitterHandler: string | null;
  shortDescription: string | null;
  websiteProbe: WebsiteProbeResult | null;
};

export type TeamActivityAiResult = {
  score: number;
  summary: string | null;
  evidence: ActivityEvidenceItem[];
  model: string;
  usage: AIUsageEntry | null;
};

const KIND_SET = new Set<string>(ACTIVITY_EVIDENCE_KINDS);

const str = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** Kinds our own checks observe today; without a source URL their date is the check date, not the model's. */
const CHECK_OBSERVED_KINDS = new Set<ActivityEvidenceKind>(['WEBSITE_DOWN', 'PARKED_DOMAIN', 'LINKEDIN_INACTIVE']);

/**
 * Validates and normalizes one evidence item; strength is re-checked server-side. A date after `today` is dropped,
 * and a check-observed item without a URL gets `today`, so a model-made-up date never reaches an admin.
 */
export function normalizeEvidenceItem(raw: unknown, today: string): ActivityEvidenceItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const kind = (typeof item.kind === 'string' && KIND_SET.has(item.kind) ? item.kind : 'OTHER') as ActivityEvidenceKind;
  const url = str(item.url, 2000);
  const stated = typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : null;
  const date = !url && CHECK_OBSERVED_KINDS.has(kind) ? today : stated && stated <= today ? stated : null;
  const claimedStrong = typeof item.strength === 'string' && item.strength.toUpperCase() === 'STRONG';
  const strength = claimedStrong && qualifiesAsStrong({ kind, url }) ? 'STRONG' : 'WEAK';
  return { kind, strength, url, date, quote: str(item.quote, MAX_QUOTE_CHARS) };
}

/** Parses the model's JSON answer (an optional ```json fence is tolerated). Null when it is not usable. */
export function parseActivityAnswer(
  text: string | null | undefined,
  today: string = new Date().toISOString().slice(0, 10)
): { score: number; summary: string | null; evidence: ActivityEvidenceItem[] } | null {
  if (!text || !text.trim()) return null;
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
  const rawScore = Number(parsed.probabilityInactive);
  if (!Number.isFinite(rawScore)) return null;
  const score = Math.min(100, Math.max(0, Math.round(rawScore)));
  const evidence = (Array.isArray(parsed.evidence) ? parsed.evidence : [])
    .map((item) => normalizeEvidenceItem(item, today))
    .filter((item): item is ActivityEvidenceItem => item !== null)
    .slice(0, MAX_EVIDENCE_ITEMS);
  return { score, summary: str(parsed.summary, MAX_SUMMARY_CHARS), evidence };
}

/**
 * AI web-search scorer for the team activity scorecard (LAB-3567, design D5). Returns null when no usable
 * score came back, so the caller keeps the previous score and retries on a later run.
 */
@Injectable()
export class TeamActivityAiService {
  private readonly logger = new Logger(TeamActivityAiService.name);

  constructor(
    private readonly aiProvider: AiProviderService,
    private readonly scrapingDog: TeamEnrichmentScrapingDogService
  ) {}

  async score(input: TeamActivityAiInput): Promise<TeamActivityAiResult | null> {
    const model = this.aiProvider.getModelName(TEAM_ACTIVITY_PROVIDER_ENV_VAR);
    const startedAt = Date.now();
    try {
      const linkedinContext = await this.linkedinContext(input);
      const tools = this.aiProvider.getWebSearchTool(TEAM_ACTIVITY_PROVIDER_ENV_VAR, {
        searchContextSize: 'medium',
        anthropicMaxUses: 4,
      });
      const {
        text,
        usage,
        experimental_providerMetadata: providerMetadata,
      } = await generateText({
        model: this.aiProvider.getResponsesModel(TEAM_ACTIVITY_PROVIDER_ENV_VAR, { useSearchGrounding: true }),
        system: TEAM_ACTIVITY_SYSTEM_PROMPT,
        ...(Object.keys(tools).length > 0 && { tools }),
        prompt: this.buildPrompt(input, linkedinContext),
        temperature: 0.1,
        maxSteps: 3,
      });
      const usageEntry = buildUsageEntry({ model, usage, providerMetadata, durationMs: Date.now() - startedAt });
      const answer = parseActivityAnswer(text);
      if (!answer) {
        this.logger.warn(`Activity AI call team="${input.name}" ok=false reason=unparseable model=${model}`);
        return null;
      }
      this.logger.log(
        `Activity AI call team="${input.name}" ok=true score=${answer.score} ${
          usageEntry ? formatUsageLog(usageEntry) : `model=${model} usage=unavailable`
        }`
      );
      return { ...answer, model, usage: usageEntry };
    } catch (error) {
      this.logger.error(
        `Activity AI call team="${input.name}" ok=false model=${model} durationMs=${Date.now() - startedAt} error="${
          error instanceof Error ? error.message : error
        }"`
      );
      return null;
    }
  }

  /** ScrapingDog LinkedIn context, only for a suspicious website and only when a LinkedIn handler exists. */
  async linkedinContext(input: TeamActivityAiInput): Promise<string | null> {
    const suspicious = !!input.websiteProbe && SUSPICIOUS_OUTCOMES.has(input.websiteProbe.outcome);
    const failing =
      !!input.websiteProbe &&
      ['DNS_FAILURE', 'CONNECTION_ERROR', 'HTTP_GONE', 'HTTP_ERROR'].includes(input.websiteProbe.outcome);
    if (!(suspicious || failing) || !input.linkedinHandler || !this.scrapingDog.isConfigured()) return null;
    const result = await this.scrapingDog.fetchCompanyProfile(input.linkedinHandler);
    if (result.kind === 'not-found') return 'The LinkedIn company page was not found (removed or renamed).';
    if (result.kind !== 'ok') return null;
    const { tagline, about, companySize, employeeCount } = result.profile;
    return [
      tagline && `Tagline: ${tagline}`,
      about && `About: ${about.slice(0, 1200)}`,
      (employeeCount || companySize) && `Headcount: ${employeeCount ?? companySize}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private buildPrompt(input: TeamActivityAiInput, linkedinContext: string | null): string {
    const probe = input.websiteProbe;
    const lines = [
      `Today: ${new Date().toISOString().slice(0, 10)}`,
      `Team: ${input.name}`,
      input.website && `Website: ${input.website}`,
      input.linkedinHandler && `LinkedIn: ${input.linkedinHandler}`,
      input.twitterHandler && `X/Twitter: ${input.twitterHandler}`,
      input.shortDescription && `Description: ${input.shortDescription}`,
      probe &&
        `Our website check today: ${probe.outcome}${probe.httpStatus ? ` (HTTP ${probe.httpStatus})` : ''}${
          probe.finalUrl ? `, final URL ${probe.finalUrl}` : ''
        }${probe.matchedPhrase ? `, matched "${probe.matchedPhrase}"` : ''}`,
      linkedinContext && `LinkedIn company page (scraped today):\n${linkedinContext}`,
    ];
    return `${lines.filter(Boolean).join('\n')}\n\nHas this team stopped operating? Answer with the JSON object only.`;
  }
}

import { generateObject, LanguageModel } from 'ai';
import { MemberAiSummarySource } from '@prisma/client';
import { MEMBER_CV_PARSE_AI_PROVIDER_ENV } from '../member-cv-imports/member-cv-imports.constants';
import { isPassingApiError } from '../member-cv-imports/member-cv-parse-log';
import { AiProviderService } from '../shared/ai-provider.service';
import { SUMMARY_MODEL_TIMEOUT_MS } from './candidate-ai-summaries.constants';
import { checkSummary, SummaryCheckCode, SummaryOutput, SummaryViolation } from './summary-checks';
import { SummaryInput } from './summary-input';
import { buildSummaryPrompt, CvSummaryOutputSchema, ProfileSummaryOutputSchema } from './summary-prompt';

export type SummaryErrorCode = SummaryCheckCode | 'MODEL_TIMEOUT' | 'MODEL_ERROR';

type CallInfo = { model: string; inputTokens: number | null; outputTokens: number | null };

export type GenerateSummaryResult =
  | ({ ok: true; summary: SummaryOutput } & CallInfo)
  | ({
      ok: false;
      errorCode: SummaryErrorCode;
      /** The provider was busy or could not be reached (429, 5xx, a lost connection): the same call may work soon. */
      isRetryable?: boolean;
      /** Model output that a check rejected, for the eval report only. Never log or store it. */
      rejected?: { output: SummaryOutput | null; violations: SummaryViolation[] };
    } & CallInfo);

/**
 * One model call and the checks on its answer (LAB-3740). It makes no second attempt itself, so the caller counts and paces
 * the calls. It does not throw, and an error holds no candidate text.
 */
export async function generateCandidateSummary(
  aiProvider: Pick<AiProviderService, 'getResponsesModel' | 'getModelName'>,
  input: SummaryInput
): Promise<GenerateSummaryResult> {
  const model = aiProvider.getModelName(MEMBER_CV_PARSE_AI_PROVIDER_ENV);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SUMMARY_MODEL_TIMEOUT_MS);
  try {
    const { object, usage } = await generateObject({
      // Grounding is on by default for Gemini: it would send the text to a search and add outside facts.
      model: withoutTemperature(
        aiProvider.getResponsesModel(MEMBER_CV_PARSE_AI_PROVIDER_ENV, { useSearchGrounding: false })
      ),
      schema: input.source === MemberAiSummarySource.CV ? CvSummaryOutputSchema : ProfileSummaryOutputSchema,
      ...buildSummaryPrompt(input),
      maxRetries: 0,
      abortSignal: abort.signal,
    });
    const call = { model, inputTokens: count(usage?.promptTokens), outputTokens: count(usage?.completionTokens) };
    const { output, violations } = checkSummary(object, input);
    if (output && violations.length === 0) return { ok: true, summary: output, ...call };
    return { ok: false, errorCode: violations[0]?.code ?? 'INVALID_SHAPE', rejected: { output, violations }, ...call };
  } catch (error) {
    const errorCode = abort.signal.aborted ? 'MODEL_TIMEOUT' : errorCodeOf(error);
    const isRetryable = errorCode === 'MODEL_ERROR' && isPassingApiError(error);
    return { ok: false, errorCode, ...(isRetryable && { isRetryable }), model, inputTokens: null, outputTokens: null };
  } finally {
    clearTimeout(timer);
  }
}

/** `generateObject` sends `temperature: 0` when none is given, and Gemini's newer models no longer take one. */
export function withoutTemperature(model: LanguageModel): LanguageModel {
  return Object.create(model, {
    doGenerate: {
      value: (options: Parameters<LanguageModel['doGenerate']>[0]) =>
        model.doGenerate({ ...options, temperature: undefined }),
    },
  }) as LanguageModel;
}

function count(tokens: number | undefined): number | null {
  return typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : null;
}

function errorCodeOf(error: unknown): SummaryErrorCode {
  const { name } = (error ?? {}) as { name?: string };
  return name === 'AI_NoObjectGeneratedError' || name === 'AI_TypeValidationError' ? 'INVALID_SHAPE' : 'MODEL_ERROR';
}

import { LanguageModel } from 'ai';

type ModelResult = Awaited<ReturnType<LanguageModel['doGenerate']>>;

/**
 * The same model, which also tells how each answer ended. When an answer cannot be used, `generateObject` throws an
 * error without the finish reason, and a safety block, an answer that was cut off and a missing field look the same.
 */
export function withFinishReason(
  model: LanguageModel,
  onFinish: (finishReason: ModelResult['finishReason']) => void
): LanguageModel {
  return Object.create(model, {
    doGenerate: {
      value: async (options: Parameters<LanguageModel['doGenerate']>[0]) => {
        const result = await model.doGenerate(options);
        onFinish(result.finishReason);
        return result;
      },
    },
  }) as LanguageModel;
}

export type SafeErrorDetails = {
  error: string;
  /** Of the response of the provider. */
  httpStatus?: number;
  /** The status word of Google, such as INVALID_ARGUMENT. */
  providerStatus?: string;
  /** Of the error or its cause, such as ECONNRESET or P2002. */
  code?: string;
  /** Characters of the answer that could not be used. */
  answerLength?: number;
};

/**
 * What the log may say about an error. Never its message: the one of the provider is free text, and a Prisma error
 * prints the data it was given, which is the CV. The words are kept only when they look like a code.
 */
export function safeErrorDetails(error: unknown): SafeErrorDetails {
  const { name, statusCode, code, cause, data, text } = (error ?? {}) as Record<string, unknown>;
  const providerError = (data as { error?: { status?: unknown } } | null | undefined)?.error;
  return {
    error: typeof name === 'string' && /^\w{1,60}$/.test(name) ? name : 'Error',
    httpStatus: typeof statusCode === 'number' ? statusCode : undefined,
    providerStatus: codeWord(providerError?.status),
    code: codeWord(code) ?? codeWord((cause as { code?: unknown } | null | undefined)?.code),
    answerLength: typeof text === 'string' ? text.length : undefined,
  };
}

function codeWord(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,49}$/.test(value) ? value : undefined;
}

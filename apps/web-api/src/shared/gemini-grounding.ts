/** Time limit to turn one Gemini grounding redirect into the page URL. */
export const REDIRECT_RESOLVE_TIMEOUT_MS = 3_000;

/** Gemini grounding gives a temporary redirect link to each page, not the page URL. */
const GEMINI_REDIRECT_RE = /^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//;

/** Aborts when the parent signal aborts or when the time limit ends. */
export function linkedSignal(timeoutMs: number, parent?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  if (parent?.aborted) abort();
  parent?.addEventListener('abort', abort);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', abort);
    },
  };
}

/**
 * Turns a Gemini grounding redirect into the page URL (the Location header). Any other URL is returned as it is.
 * On failure the redirect link stays and `onError` is called.
 */
export async function resolveGroundingUrl(
  url: string,
  options: { parent?: AbortSignal; onError?: (error: unknown) => void } = {}
): Promise<string> {
  if (!GEMINI_REDIRECT_RE.test(url)) return url;
  const { signal, done } = linkedSignal(REDIRECT_RESOLVE_TIMEOUT_MS, options.parent);
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', signal });
    const location = response.headers.get('location');
    // Only the header is needed; release the body so the connection is freed.
    await response.body?.cancel().catch(() => undefined);
    return location && /^https?:\/\//.test(location) ? location : url;
  } catch (error) {
    options.onError?.(error);
    return url;
  } finally {
    done();
  }
}

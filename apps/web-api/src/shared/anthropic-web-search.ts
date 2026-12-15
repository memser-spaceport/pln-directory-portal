import { usesOpusRequestRules } from './ai-provider.service';
import { anthropicAuth } from './anthropic-auth';

/**
 * Claude with its server-side web search tool, called through the Messages API. The installed `@ai-sdk/anthropic`
 * neither sends this tool nor parses its result blocks, so `generateText` cannot be used for a searched answer.
 */

const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const WEB_SEARCH_TOOL_TYPE = 'web_search_20250305';
const DEFAULT_MAX_TOKENS = 4096;
const DEFAULT_TIMEOUT_MS = 120_000;
/** A long turn can pause; it is continued at most this many times. */
export const MAX_PAUSE_CONTINUATIONS = 3;
/** Price of one completed search, charged on top of the tokens. */
export const ANTHROPIC_WEB_SEARCH_COST_USD = 0.01;

export type AnthropicWebSearchInput = {
  model: string;
  system: string;
  prompt: string;
  maxSearches: number;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
};

export type AnthropicWebSearchResult = {
  /** The answer: the text after the last search result. */
  text: string;
  /** Every page URL the searches returned. */
  urls: string[];
  /** Searches that completed, also with no results. A search that failed is not counted. */
  completedSearches: number;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
};

type ContentBlock = { type: string; text?: string; content?: unknown };

type MessagesResponse = {
  content?: ContentBlock[];
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { type?: string; message?: string };
};

async function authHeaders(): Promise<Record<string, string>> {
  if (anthropicAuth.mode === 'wif') return { authorization: `Bearer ${await anthropicAuth.getWifAccessToken()}` };
  const apiKey = anthropicAuth.getApiKey();
  if (!apiKey) throw new Error('CLAUDE_API_KEY/ANTHROPIC_API_KEY missing');
  return { 'x-api-key': apiKey };
}

function readBlocks(blocks: ContentBlock[]): Pick<AnthropicWebSearchResult, 'text' | 'urls' | 'completedSearches'> {
  const urls = new Set<string>();
  let completedSearches = 0;
  let text = '';
  for (const block of blocks) {
    if (block.type === 'text') text += block.text ?? '';
    if (block.type !== 'web_search_tool_result') continue;
    text = '';
    // A completed search has a list here, an empty one when nothing matched. A failed search has an error object.
    if (!Array.isArray(block.content)) continue;
    completedSearches++;
    for (const page of block.content as { url?: unknown }[]) {
      if (typeof page?.url === 'string') urls.add(page.url);
    }
  }
  return { text, urls: [...urls], completedSearches };
}

/** Asks Claude with web search. Throws on an API error, a timeout or an unfinished answer. */
export async function askClaudeWithWebSearch(input: AnthropicWebSearchInput): Promise<AnthropicWebSearchResult> {
  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const blocks: ContentBlock[] = [];
  let promptTokens = 0;
  let completionTokens = 0;

  try {
    for (let continuation = 0; ; continuation++) {
      const response = await fetch(MESSAGES_URL, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          ...(await authHeaders()),
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: input.model,
          max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
          system: input.system,
          messages: [
            { role: 'user', content: input.prompt },
            ...(blocks.length > 0 ? [{ role: 'assistant', content: blocks }] : []),
          ],
          tools: [{ type: WEB_SEARCH_TOOL_TYPE, name: 'web_search', max_uses: input.maxSearches }],
          ...(input.temperature !== undefined && !usesOpusRequestRules(input.model)
            ? { temperature: input.temperature }
            : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as MessagesResponse;
      if (!response.ok) {
        throw new Error(`Claude web search failed: HTTP ${response.status} ${body.error?.message ?? ''}`.trim());
      }
      blocks.push(...(body.content ?? []));
      promptTokens += body.usage?.input_tokens ?? 0;
      completionTokens += body.usage?.output_tokens ?? 0;

      if (body.stop_reason === 'end_turn') break;
      if (body.stop_reason !== 'pause_turn' || continuation >= MAX_PAUSE_CONTINUATIONS) {
        throw new Error(`Claude web search did not finish: stop_reason=${body.stop_reason ?? 'unknown'}`);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Claude web search timed out after ${timeoutMs} ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }

  return {
    ...readBlocks(blocks),
    usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
  };
}

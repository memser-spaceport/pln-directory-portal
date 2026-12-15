jest.mock('./ai-provider.service', () => ({
  usesOpusRequestRules: (model: string) => /opus|sonnet-5/i.test(model),
}));

import { anthropicAuth } from './anthropic-auth';
import { MAX_PAUSE_CONTINUATIONS, askClaudeWithWebSearch } from './anthropic-web-search';

const reply = (body: Record<string, unknown>, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const text = (value: string) => ({ type: 'text', text: value });
const query = { type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'acme' } };
const found = (...urls: string[]) => ({
  type: 'web_search_tool_result',
  tool_use_id: 's1',
  content: urls.map((url) => ({ type: 'web_search_result', url, title: url, encrypted_content: 'enc' })),
});
const failed = {
  type: 'web_search_tool_result',
  tool_use_id: 's1',
  content: { type: 'web_search_tool_result_error', error_code: 'unavailable' },
};
const done = (content: unknown[]) =>
  reply({ content, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10 } });

describe('askClaudeWithWebSearch', () => {
  const env = process.env;
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;
  const ask = (extra = {}) =>
    askClaudeWithWebSearch({ model: 'claude-sonnet-4-6', system: 'sys', prompt: 'ask', maxSearches: 4, ...extra });
  const sent = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

  beforeEach(() => {
    process.env = { ...env, CLAUDE_API_KEY: 'test-key' };
    delete process.env.ANTHROPIC_AUTH_MODE;
    fetchMock = jest.fn();
    global.fetch = fetchMock as any;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    process.env = env;
    global.fetch = realFetch;
  });

  it('returns the text after the last search, joined over its citation blocks, and the page URLs', async () => {
    fetchMock.mockResolvedValue(
      done([text('I will search {'), query, found('https://a.io/x', 'https://b.io/y'), text('{"score"'), text(': 1}')])
    );
    expect(await ask()).toEqual({
      text: '{"score": 1}',
      urls: ['https://a.io/x', 'https://b.io/y'],
      completedSearches: 1,
      usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110 },
    });
  });

  it('counts a search with no results as completed', async () => {
    fetchMock.mockResolvedValue(done([query, found(), text('nothing')]));
    expect(await ask()).toMatchObject({ completedSearches: 1, urls: [], text: 'nothing' });
  });

  it('does not count failed searches', async () => {
    fetchMock.mockResolvedValue(done([query, failed, text('guess')]));
    expect(await ask()).toMatchObject({ completedSearches: 0, urls: [] });
  });

  it('reports no search when the model only answers', async () => {
    fetchMock.mockResolvedValue(done([text('from memory')]));
    expect(await ask()).toMatchObject({ completedSearches: 0, text: 'from memory' });
  });

  it('continues a paused turn with the unchanged content and sums the usage', async () => {
    const paused = [query, found('https://a.io/x')];
    fetchMock
      .mockResolvedValueOnce(
        reply({ content: paused, stop_reason: 'pause_turn', usage: { input_tokens: 50, output_tokens: 5 } })
      )
      .mockResolvedValueOnce(done([text('answer')]));

    expect(await ask()).toMatchObject({
      text: 'answer',
      urls: ['https://a.io/x'],
      usage: { promptTokens: 150, completionTokens: 15, totalTokens: 165 },
    });
    expect(sent(1).messages).toEqual([
      { role: 'user', content: 'ask' },
      { role: 'assistant', content: paused },
    ]);
  });

  it('gives up on a turn that keeps pausing', async () => {
    fetchMock.mockResolvedValue(reply({ content: [query], stop_reason: 'pause_turn' }));
    await expect(ask()).rejects.toThrow('stop_reason=pause_turn');
    expect(fetchMock).toHaveBeenCalledTimes(MAX_PAUSE_CONTINUATIONS + 1);
  });

  it.each(['max_tokens', 'refusal'])('throws on stop_reason %s', async (stop_reason) => {
    fetchMock.mockResolvedValue(reply({ content: [text('{"half')], stop_reason }));
    await expect(ask()).rejects.toThrow(`stop_reason=${stop_reason}`);
  });

  it('throws with the API message on HTTP 400', async () => {
    fetchMock.mockResolvedValue(reply({ error: { message: 'web search is not enabled' } }, 400));
    await expect(ask()).rejects.toThrow('HTTP 400 web search is not enabled');
  });

  it('times out', async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    );
    await expect(ask({ timeoutMs: 5 })).rejects.toThrow('timed out after 5 ms');
  });

  it('sends the search tool, the API key and the temperature', async () => {
    fetchMock.mockResolvedValue(done([text('x')]));
    await ask({ temperature: 0.1 });
    expect(sent()).toMatchObject({
      model: 'claude-sonnet-4-6',
      system: 'sys',
      temperature: 0.1,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }],
    });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'x-api-key': 'test-key' });
  });

  it('sends a bearer token and no API key in WIF mode', async () => {
    process.env.ANTHROPIC_AUTH_MODE = 'wif';
    jest.spyOn(anthropicAuth, 'getWifAccessToken').mockResolvedValue('short-lived');
    fetchMock.mockResolvedValue(done([text('x')]));
    await ask();
    const { headers } = fetchMock.mock.calls[0][1];
    expect(headers.authorization).toBe('Bearer short-lived');
    expect(headers).not.toHaveProperty('x-api-key');
  });

  it('omits the temperature for a model that rejects it', async () => {
    fetchMock.mockResolvedValue(done([text('x')]));
    await ask({ model: 'claude-sonnet-5-5', temperature: 0.1 });
    expect(sent()).not.toHaveProperty('temperature');
  });
});

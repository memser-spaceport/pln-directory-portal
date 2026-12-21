import { ZodValidationPipe } from '@abitia/zod-dto';
import { HuskyChatDto, HuskyChatSchema } from '../../../../libs/contracts/src/schema/husky-chat';

describe('HuskyChatSchema size caps', () => {
  const valid = { question: 'hi', threadId: 't', chatId: 'c' };

  it('accepts a normal request', () => {
    expect(HuskyChatSchema.safeParse(valid).success).toBe(true);
  });

  it('rejects an oversized question', () => {
    expect(HuskyChatSchema.safeParse({ ...valid, question: 'a'.repeat(2001) }).success).toBe(false);
  });

  it('rejects an oversized chat summary array', () => {
    const chatSummary = {
      user: 'u',
      system: 's',
      sources: Array(21).fill('x'),
      followUpQuestions: [],
      actions: [],
      threadId: 't',
      chatId: 'c',
    };
    expect(HuskyChatSchema.safeParse({ ...valid, chatSummary }).success).toBe(false);
  });

  it('rejects an oversized chat summary string', () => {
    const chatSummary = {
      user: 'u'.repeat(8001),
      system: 's',
      sources: [],
      followUpQuestions: [],
      actions: [],
      threadId: 't',
      chatId: 'c',
    };
    expect(HuskyChatSchema.safeParse({ ...valid, chatSummary }).success).toBe(false);
  });

  it('accepts a blog follow-up chatSummary without sources and with a long system answer', () => {
    const chatSummary = {
      user: 'u',
      system: 's'.repeat(16000),
      threadId: 't',
      chatId: 'c',
    };
    expect(HuskyChatSchema.safeParse({ ...valid, chatSummary }).success).toBe(true);
  });

  it('rejects an oversized chat summary system answer', () => {
    const chatSummary = {
      user: 'u',
      system: 's'.repeat(24001),
      threadId: 't',
      chatId: 'c',
    };
    expect(HuskyChatSchema.safeParse({ ...valid, chatSummary }).success).toBe(false);
  });

  it('normalizes null system and null source entries from EmptyStringToNullInterceptor', () => {
    const parsed = HuskyChatSchema.safeParse({
      ...valid,
      chatSummary: {
        user: 'u',
        system: null,
        sources: ['https://example.com', null],
        threadId: 't',
        chatId: 'c',
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.chatSummary?.system).toBe('');
      expect(parsed.data.chatSummary?.sources).toEqual(['https://example.com']);
    }
  });

  it('rejects an oversized question through the route pipe', () => {
    let status: number | undefined;
    try {
      new ZodValidationPipe().transform(
        { ...valid, question: 'a'.repeat(2001) },
        { type: 'body', metatype: HuskyChatDto }
      );
    } catch (err: any) {
      status = err.getStatus();
    }
    expect(status).toBe(422);
  });
});

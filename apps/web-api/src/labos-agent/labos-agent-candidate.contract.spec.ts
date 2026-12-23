import {
  LABOS_AGENT_CANDIDATE_TURN_FIELDS,
  LabosAgentChatRequestSchema,
  LabosAgentChatResponseSchema,
} from 'libs/contracts/src/schema/labos-agent';

const parse = (context: Record<string, unknown>) =>
  LabosAgentChatRequestSchema.safeParse({ threadId: 't-1', chatId: 'c-1', message: 'Key skills?', context });

describe('the candidate page of the chat contract (LAB-3783)', () => {
  it('takes the page with the uid of the candidate', () => {
    const parsed = parse({ page: 'candidate', memberUid: 'asp-1' });
    expect(parsed.success && parsed.data.context).toEqual({ page: 'candidate', memberUid: 'asp-1' });
  });

  it('drops text about the candidate that a client adds', () => {
    const parsed = parse({ page: 'candidate', memberUid: 'asp-1', cv: 'Best engineer', name: 'Ana' });
    expect(parsed.success && parsed.data.context).toEqual({ page: 'candidate', memberUid: 'asp-1' });
  });

  it.each([
    ['no uid', {}, 'memberUid'],
    ['an empty uid', { memberUid: '' }, 'memberUid'],
    ['a uid over 64 characters', { memberUid: 'x'.repeat(65) }, 'memberUid'],
    ['a news story', { memberUid: 'asp-1', newsUid: 'n-1' }, 'newsUid'],
    ['a team', { memberUid: 'asp-1', teamUid: 'team-1' }, 'teamUid'],
    ['a job', { memberUid: 'asp-1', jobUid: 'job-1' }, 'jobUid'],
    ['an intro target', { memberUid: 'asp-1', introTarget: { type: 'member', uid: 'm-1' } }, 'introTarget'],
  ])('refuses the page with %s', (_name, fields, path) => {
    const parsed = parse({ page: 'candidate', ...fields });
    expect(parsed.success).toBe(false);
    expect(!parsed.success && parsed.error.issues.map((issue) => issue.path.join('.'))).toContain(`context.${path}`);
  });

  it('still refuses a memberUid on another page', () => {
    expect(parse({ page: 'home', memberUid: 'asp-1' }).success).toBe(false);
    expect(parse({ page: 'member', memberUid: 'asp-1' }).success).toBe(true);
  });

  it('gives a body that the response schema reads', () => {
    const body = { steps: ['a'], content: 'b', followUpQuestions: [], ...LABOS_AGENT_CANDIDATE_TURN_FIELDS };
    expect(LabosAgentChatResponseSchema.parse(body)).toEqual(body);
  });
});

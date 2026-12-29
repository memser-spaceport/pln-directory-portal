jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JobSearchStatus } from '@prisma/client';
import { buildSummaryInput, summaryMemberSelect } from '../candidate-ai-summaries/summary-input';
import { CandidatePoolService } from './candidate-pool.service';
import { candidatesPageRoleWhere } from './candidates-launch-audience';

const LEAD = {
  uid: 'lead-1',
  email: 'lead@example.com',
  name: 'Ada Lovelace',
  role: 'Head of Talent',
  isDirectoryAdmin: false,
};
const ADMIN = { ...LEAD, uid: 'admin-1', isDirectoryAdmin: true };
const MEMBER = { ...LEAD, uid: 'member-1', isDirectoryAdmin: false };

function aspirant(overrides: Record<string, unknown> = {}) {
  return {
    uid: 'asp-1',
    name: 'Lena Hoffmann',
    bio: 'Backend engineer.',
    aboutYou: null,
    role: 'Senior Backend Engineer',
    currentCompany: 'N26',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    jobSearchStatus: JobSearchStatus.ACTIVELY_LOOKING,
    linkedinHandler: 'lena',
    githubHandler: null,
    customSkills: [],
    image: { url: 'https://cdn.example/lena.png' },
    location: { city: 'Berlin', country: 'Germany' },
    skills: [{ title: 'Go' }, { title: 'PostgreSQL' }, { title: 'gRPC' }],
    experiences: [
      {
        title: 'Backend Engineer',
        company: 'N26',
        description: '<p>Ledger</p>',
        startDate: new Date('2020-01-01'),
        endDate: null,
        isModifiedByUser: true,
      },
    ],
    cvImport: {
      uploadedAt: new Date('2026-02-01T00:00:00.000Z'),
      originalFilename: 'lena.pdf',
      payload: { role: 'Backend', skills: ['libp2p'], experiences: [] },
    },
    ...overrides,
  };
}

import { CandidatePoolItemSchema, CANDIDATES_ANNOUNCEMENT_UI_FLAG } from 'libs/contracts/src/schema/candidate-pool';
import { UI_FLAG_KEY_REGEX } from 'libs/contracts/src/schema/ui-flags';

describe('CandidatePoolService', () => {
  const findMemberByEmail = jest.fn();
  const teamMemberRoleFindMany = jest.fn();
  const jobOpeningFindMany = jest.fn();
  const memberFindMany = jest.fn();
  const memberFindFirst = jest.fn();
  const memberFindUnique = jest.fn();
  const audienceIncludes = jest.fn();
  const sendHtmlEmail = jest.fn();
  const isEmailServiceEnabled = jest.fn();
  const agentIsEnabled = jest.fn();
  const hasPermission = jest.fn();

  const service = new CandidatePoolService(
    {
      teamMemberRole: { findMany: teamMemberRoleFindMany },
      jobOpening: { findMany: jobOpeningFindMany },
      member: { findMany: memberFindMany, findFirst: memberFindFirst, findUnique: memberFindUnique },
    } as never,
    { findMemberByEmail } as never,
    { sendHtmlEmail, isEmailServiceEnabled } as never,
    { includes: audienceIncludes } as never,
    { isEnabled: agentIsEnabled } as never,
    { hasPermission } as never
  );

  beforeEach(() => {
    jest.clearAllMocks();
    teamMemberRoleFindMany.mockResolvedValue([]);
    jobOpeningFindMany.mockResolvedValue([]);
    memberFindFirst.mockResolvedValue(null);
    isEmailServiceEnabled.mockReturnValue(false);
    hasPermission.mockResolvedValue({ allowed: false });
  });

  it('denies access to a member with no role that opens the page', async () => {
    findMemberByEmail.mockResolvedValue(MEMBER);
    await expect(service.access('member@example.com')).resolves.toEqual({ canAccess: false, leadTeams: [] });
  });

  it('grants access to a directory admin', async () => {
    findMemberByEmail.mockResolvedValue(ADMIN);
    await expect(service.access('admin@example.com')).resolves.toEqual({ canAccess: true, leadTeams: [] });
  });

  it('grants access to a member with candidates.view and no lead role', async () => {
    findMemberByEmail.mockResolvedValue(MEMBER);
    hasPermission.mockResolvedValue({ allowed: true });
    memberFindFirst.mockResolvedValue({ uid: 'member-1' });
    await expect(service.access('member@example.com')).resolves.toEqual({ canAccess: true, leadTeams: [] });
  });

  it('grants access to a current portfolio team lead and lists live roles', async () => {
    findMemberByEmail.mockResolvedValue(LEAD);
    teamMemberRoleFindMany.mockResolvedValue([
      { teamLead: true, team: { uid: 'team-1', name: 'Filecoin Foundation' } },
    ]);
    jobOpeningFindMany.mockResolvedValue([{ uid: 'role-1', roleTitle: 'Protocol Engineer', teamUid: 'team-1' }]);

    await expect(service.access('lead@example.com')).resolves.toEqual({
      canAccess: true,
      leadTeams: [
        {
          uid: 'team-1',
          name: 'Filecoin Foundation',
          openRoles: [{ uid: 'role-1', title: 'Protocol Engineer' }],
        },
      ],
    });
    // Which roles it reads is run over rows in `candidates-launch-audience.spec.ts`.
    expect(teamMemberRoleFindMany.mock.calls[0][0].where).toEqual(candidatesPageRoleWhere('lead-1', expect.any(Date)));
    // Written out, not read from `openRolesWhere`: the launch email shares it (LAB-3738) and must not change the page.
    expect(jobOpeningFindMany.mock.calls).toEqual([
      [
        {
          where: {
            teamUid: { in: ['team-1'] },
            inactiveAt: null,
            publishedAt: { not: null },
            status: {
              notIn: [
                'STALE',
                'CLOSED_DUPLICATE',
                'CLOSED_INCORRECT_SIGNAL',
                'CLOSED_NOT_HIRING_SIGNAL',
                'CLOSED_ROLE_FILLED',
              ],
            },
          },
          select: { uid: true, roleTitle: true, teamUid: true },
          orderBy: { publishedAt: 'desc' },
        },
      ],
    ]);
  });

  it('refuses the list to a member without access', async () => {
    findMemberByEmail.mockResolvedValue(MEMBER);
    await expect(service.list('member@example.com')).rejects.toBeInstanceOf(ForbiddenException);
    expect(memberFindMany).not.toHaveBeenCalled();
  });

  it('lists job aspirants who are not marked not-looking, most complete first', async () => {
    findMemberByEmail.mockResolvedValue(ADMIN);
    memberFindMany.mockResolvedValue([
      aspirant({
        uid: 'thin',
        name: 'Thin Profile',
        bio: null,
        role: null,
        linkedinHandler: null,
        skills: [],
        experiences: [],
        cvImport: null,
        location: null,
        image: null,
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      }),
      aspirant({ uid: 'full', name: 'Full Profile' }),
    ]);

    const result = await service.list('admin@example.com');

    expect(memberFindMany.mock.calls[0][0].where.policyAssignmentsV2).toEqual({
      some: { policy: { code: 'job_aspirant' } },
    });
    expect(result.candidates.map((item) => item.uid)).toEqual(['full', 'thin']);
    expect(result.candidates[0]).toMatchObject({
      location: 'Berlin, Germany',
      country: 'Germany',
      jobSearchStatus: 'actively-looking',
      hasCv: true,
      cvFileName: 'lena.pdf',
      skills: ['Go', 'PostgreSQL', 'gRPC'],
    });
    expect(result.candidates[0].searchText).toContain('libp2p');
    expect(result.candidates[0].completenessScore).toBeGreaterThan(result.candidates[1].completenessScore);
  });

  describe('the AI summary (LAB-3740)', () => {
    const saved = { ...process.env };
    const POINTS = ['Works on the ledger at N26.'];

    /** A row as the list loads it with the flag on, with a summary made from its present CV or bio. */
    function withSummary(overrides: Record<string, unknown> = {}, summary: Record<string, unknown> = {}) {
      const base = aspirant();
      const row = {
        ...base,
        twitterHandler: null,
        telegramHandler: null,
        discordHandler: null,
        blueskyHandler: null,
        experiences: base.experiences.map((entry) => ({ ...entry, isCurrent: true })),
        cvImport: { ...base.cvImport, status: 'SUCCEEDED', updatedAt: new Date('2026-02-01T00:00:00.000Z') },
        ...overrides,
      };
      const { input } = buildSummaryInput(row as never, new Date());
      return {
        ...row,
        aiSummary: {
          source: input?.source,
          status: 'READY',
          inputHash: input?.inputHash,
          brief: 'Backend engineer who works on payment ledgers.',
          points: input?.source === 'CV' ? POINTS : [],
          ...summary,
        },
      };
    }

    const listed = async (...rows: unknown[]) => {
      memberFindMany.mockResolvedValue(rows);
      return (await service.list('admin@example.com')).candidates;
    };

    beforeEach(() => {
      process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
      process.env.CANDIDATE_AI_SUMMARIES_MEMBER_UIDS = 'all';
      findMemberByEmail.mockResolvedValue(ADMIN);
    });
    afterEach(() => {
      process.env = { ...saved };
    });

    it('returns only the source, the brief and the points, and the contract accepts it', async () => {
      const [item] = await listed(withSummary());
      expect(item.aiSummary).toEqual({
        source: 'cv',
        brief: 'Backend engineer who works on payment ledgers.',
        points: POINTS,
      });
      expect(CandidatePoolItemSchema.parse(item)).toEqual(item);
      expect(item.searchText).not.toContain('payment ledgers');
    });

    it('returns a bio summary as `profile` with no points', async () => {
      const [item] = await listed(withSummary({ cvImport: null }, { points: ['Left over.'] }));
      expect(item.aiSummary).toMatchObject({ source: 'profile', points: [] });
    });

    it.each([
      ['the bio changed', { cvImport: null }, { bio: 'I write compilers.' }],
      ['the CV was removed', {}, { cvImport: null }],
      [
        'another CV took its place',
        {},
        { cvImport: { status: 'SUCCEEDED', updatedAt: new Date(), payload: { role: 'Designer', skills: ['Figma'] } } },
      ],
      ['there is no source any more', { cvImport: null }, { bio: null }],
    ])('returns null when %s since it was made', async (_label, before, after) => {
      const row = withSummary(before);
      expect((await listed(row))[0].aiSummary).not.toBeNull();
      expect((await listed({ ...row, ...after }))[0].aiSummary).toBeNull();
    });

    it.each([
      ['no row', null],
      ['a run that is not finished', { status: 'RUNNING', brief: null }],
      ['a failed run', { status: 'FAILED', brief: null }],
      ['a run that is not finished but has a text', { status: 'RUNNING' }],
    ])('returns null for %s', async (_label, summary) => {
      const row = summary ? withSummary({}, summary) : { ...withSummary(), aiSummary: null };
      expect((await listed(row))[0].aiSummary).toBeNull();
    });

    it('returns null and does not read the table with the flag off', async () => {
      process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'false';
      expect((await listed(withSummary()))[0].aiSummary).toBeNull();
      expect(memberFindMany.mock.calls[0][0].select).not.toHaveProperty('aiSummary');
    });

    it('loads every field the hash is made of', async () => {
      await listed();
      const { select } = memberFindMany.mock.calls[0][0];
      expect(select).toMatchObject(summaryMemberSelect);
      expect(select.cvImport.select.originalFilename).toBe(true);
      expect(Object.keys(select.aiSummary.select).sort()).toEqual(['brief', 'inputHash', 'points', 'source', 'status']);
    });

    it('lets other requests run after every 25 rows, and keeps every row', async () => {
      let others = 0;
      let done = false;
      const tick = () => {
        if (done) return;
        others += 1;
        setImmediate(tick);
      };
      setImmediate(tick);
      const items = await listed(...Array.from({ length: 80 }, (_, index) => withSummary({ uid: `asp-${index}` })));
      done = true;
      expect(items).toHaveLength(80);
      expect(others).toBeGreaterThanOrEqual(3);
    });

    it('a broken row loses its summary and does not close the page', async () => {
      const logged = jest.spyOn((service as any).logger, 'error').mockImplementation(() => undefined);
      const broken = withSummary({ uid: 'broken' });
      Object.defineProperty(broken.cvImport, 'status', {
        get: () => {
          throw new Error('text of the CV');
        },
      });
      const items = await listed(broken, withSummary({ uid: 'fine' }));
      expect(items.map((item) => [item.uid, item.aiSummary !== null]).sort()).toEqual([
        ['broken', false],
        ['fine', true],
      ]);
      expect(items.map((item) => [item.uid, item.agentReadsCv]).sort()).toEqual([
        ['broken', false],
        ['fine', true],
      ]);
      expect(logged.mock.calls).toEqual([
        ['candidate summary of broken cannot be read: Error'],
        ['CV of broken cannot be read: Error'],
      ]);
    });
  });

  it('refuses reach-out without access', async () => {
    findMemberByEmail.mockResolvedValue(MEMBER);
    await expect(service.reachOut('member@example.com', 'asp-1', 'Hello')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('404s when the target is not an eligible aspirant', async () => {
    findMemberByEmail.mockResolvedValue(ADMIN);
    memberFindFirst.mockResolvedValue(null);
    await expect(service.reachOut('admin@example.com', 'gone', 'Hello')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a candidate with no email', async () => {
    findMemberByEmail.mockResolvedValue(ADMIN);
    memberFindFirst.mockResolvedValue({ uid: 'asp-1', email: null, name: 'Lena' });
    await expect(service.reachOut('admin@example.com', 'asp-1', 'Hello')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sends reach-out when email is enabled', async () => {
    findMemberByEmail.mockResolvedValue(LEAD);
    teamMemberRoleFindMany.mockResolvedValue([
      { teamLead: true, team: { uid: 'team-1', name: 'Filecoin Foundation' } },
    ]);
    memberFindFirst.mockResolvedValue({ uid: 'asp-1', email: 'lena@example.com', name: 'Lena Hoffmann' });
    isEmailServiceEnabled.mockReturnValue(true);
    sendHtmlEmail.mockResolvedValue({});
    process.env.WEB_UI_BASE_URL = 'https://directory.example';

    await expect(service.reachOut('lead@example.com', 'asp-1', 'Let us talk.')).resolves.toEqual({ sent: true });
    expect(sendHtmlEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ['lena@example.com'],
        replyTo: 'lead@example.com',
      })
    );
  });

  it('lets a portfolio lead view a pool aspirant CV and nobody else', async () => {
    teamMemberRoleFindMany.mockResolvedValue([]);
    memberFindFirst.mockResolvedValue(null);
    await expect(service.canViewAspirantCv('member-1', 'asp-1')).resolves.toBe(false);

    hasPermission.mockResolvedValue({ allowed: true });
    memberFindFirst.mockResolvedValueOnce({ uid: 'member-1' }).mockResolvedValueOnce({ uid: 'asp-1' });
    await expect(service.canViewAspirantCv('member-1', 'asp-1')).resolves.toBe(true);

    teamMemberRoleFindMany.mockResolvedValue([
      { teamLead: true, team: { uid: 'team-1', name: 'Filecoin Foundation' } },
    ]);
    memberFindFirst.mockResolvedValue({ uid: 'asp-1' });
    await expect(service.canViewAspirantCv('lead-1', 'asp-1')).resolves.toBe(true);
    expect(memberFindFirst.mock.calls.at(-1)[0].where.uid).toBe('asp-1');
  });
  describe('announcement', () => {
    const env = { ...process.env };
    beforeEach(() => {
      process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = 'true';
      findMemberByEmail.mockResolvedValue(MEMBER);
      audienceIncludes.mockResolvedValue(true);
      memberFindUnique.mockResolvedValue({ uiFlags: null });
    });
    afterEach(() => {
      process.env = { ...env };
    });

    describe('the launch switch', () => {
      it.each([undefined, '', 'false', 'FALSE', 'True1', 'yes', '1', ' '])(
        'is off for CANDIDATES_LAUNCH_MODAL_ENABLED=%j: a lead who has not seen it gets show false, with no database call',
        async (value) => {
          if (value === undefined) delete process.env.CANDIDATES_LAUNCH_MODAL_ENABLED;
          else process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = value;
          await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
          expect(findMemberByEmail).not.toHaveBeenCalled();
          expect(memberFindUnique).not.toHaveBeenCalled();
          expect(audienceIncludes).not.toHaveBeenCalled();
          expect(teamMemberRoleFindMany).not.toHaveBeenCalled();
        }
      );

      it.each(['true', 'True', 'TRUE', ' true ', '\ttrue\n'])(
        'is on for %j and behaves as without a switch',
        async (value) => {
          process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = value;
          await expect(service.announcement('member@example.com')).resolves.toEqual({ show: true });
          expect(audienceIncludes).toHaveBeenCalledWith('member-1');
          memberFindUnique.mockResolvedValue({ uiFlags: { [CANDIDATES_ANNOUNCEMENT_UI_FLAG]: true } });
          await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
        }
      );

      it('is read on each request', async () => {
        process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = 'false';
        await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
        process.env.CANDIDATES_LAUNCH_MODAL_ENABLED = 'true';
        await expect(service.announcement('member@example.com')).resolves.toEqual({ show: true });
      });

      it('does not decide who can open the page', async () => {
        delete process.env.CANDIDATES_LAUNCH_MODAL_ENABLED;
        findMemberByEmail.mockResolvedValue(ADMIN);
        await expect(service.access('admin@example.com')).resolves.toEqual({ canAccess: true, leadTeams: [] });
      });
    });

    it('uses a flag key the ui-flags PATCH accepts', () => {
      expect(CANDIDATES_ANNOUNCEMENT_UI_FLAG).toMatch(UI_FLAG_KEY_REGEX);
    });

    it('shows to a member in the launch audience who has not seen it', async () => {
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: true });
      expect(audienceIncludes).toHaveBeenCalledWith('member-1');
      expect(memberFindUnique).toHaveBeenCalledWith({ where: { uid: 'member-1' }, select: { uiFlags: true } });
    });

    it('hides it once seen, without reading the audience', async () => {
      memberFindUnique.mockResolvedValue({ uiFlags: { [CANDIDATES_ANNOUNCEMENT_UI_FLAG]: true } });
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
      expect(audienceIncludes).not.toHaveBeenCalled();
    });

    it('hides it for a member outside the launch audience', async () => {
      audienceIncludes.mockResolvedValue(false);
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
    });

    it('hides it for an unknown member, with no audience read', async () => {
      findMemberByEmail.mockResolvedValue(null);
      await expect(service.announcement('nobody@example.com')).resolves.toEqual({ show: false });
      expect(audienceIncludes).not.toHaveBeenCalled();
    });

    it('hides it when the member row is gone', async () => {
      memberFindUnique.mockResolvedValue(null);
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: false });
    });

    it('hides it for a Directory Admin outside the launch audience', async () => {
      findMemberByEmail.mockResolvedValue(ADMIN);
      audienceIncludes.mockResolvedValue(false);
      await expect(service.announcement('admin@example.com')).resolves.toEqual({ show: false });
      expect(audienceIncludes).toHaveBeenCalledWith('admin-1');
    });

    it('shows when uiFlags is null', async () => {
      memberFindUnique.mockResolvedValue({ uiFlags: null });
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: true });
    });

    it('shows when uiFlags has other keys only', async () => {
      memberFindUnique.mockResolvedValue({ uiFlags: { other_callout: true } });
      await expect(service.announcement('member@example.com')).resolves.toEqual({ show: true });
    });
  });
});

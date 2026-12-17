jest.mock('../members/members.service', () => ({ MembersService: class MembersService {} }));

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JobSearchStatus } from '@prisma/client';
import { CandidatePoolService } from './candidate-pool.service';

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

describe('CandidatePoolService', () => {
  const findMemberByEmail = jest.fn();
  const teamMemberRoleFindMany = jest.fn();
  const jobOpeningFindMany = jest.fn();
  const memberFindMany = jest.fn();
  const memberFindFirst = jest.fn();
  const sendHtmlEmail = jest.fn();
  const isEmailServiceEnabled = jest.fn();

  const service = new CandidatePoolService(
    {
      teamMemberRole: { findMany: teamMemberRoleFindMany },
      jobOpening: { findMany: jobOpeningFindMany },
      member: { findMany: memberFindMany, findFirst: memberFindFirst },
    } as never,
    { findMemberByEmail } as never,
    { sendHtmlEmail, isEmailServiceEnabled } as never
  );

  beforeEach(() => {
    jest.clearAllMocks();
    teamMemberRoleFindMany.mockResolvedValue([]);
    jobOpeningFindMany.mockResolvedValue([]);
    isEmailServiceEnabled.mockReturnValue(false);
  });

  it('denies access to a member who leads no portfolio team', async () => {
    findMemberByEmail.mockResolvedValue(MEMBER);
    await expect(service.access('member@example.com')).resolves.toEqual({ canAccess: false, leadTeams: [] });
  });

  it('grants access to a directory admin', async () => {
    findMemberByEmail.mockResolvedValue(ADMIN);
    await expect(service.access('admin@example.com')).resolves.toEqual({ canAccess: true, leadTeams: [] });
  });

  it('grants access to a current portfolio team lead and lists live roles', async () => {
    findMemberByEmail.mockResolvedValue(LEAD);
    teamMemberRoleFindMany.mockResolvedValue([{ team: { uid: 'team-1', name: 'Filecoin Foundation' } }]);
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
    expect(teamMemberRoleFindMany.mock.calls[0][0].where.teamLead).toBe(true);
    expect(JSON.stringify(teamMemberRoleFindMany.mock.calls[0][0].where)).toContain('PL Portfolio');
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
    teamMemberRoleFindMany.mockResolvedValue([{ team: { uid: 'team-1', name: 'Filecoin Foundation' } }]);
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
    await expect(service.canViewAspirantCv('member-1', 'asp-1')).resolves.toBe(false);

    teamMemberRoleFindMany.mockResolvedValue([{ team: { uid: 'team-1', name: 'Filecoin Foundation' } }]);
    memberFindFirst.mockResolvedValue({ uid: 'asp-1' });
    await expect(service.canViewAspirantCv('lead-1', 'asp-1')).resolves.toBe(true);
    expect(memberFindFirst.mock.calls.at(-1)[0].where.uid).toBe('asp-1');
  });
});

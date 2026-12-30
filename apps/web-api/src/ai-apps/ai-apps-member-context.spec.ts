import { NotFoundException } from '@nestjs/common';

// axios ships ESM (not in the jest transform allowlist) and the member-context
// path under test never calls it.
jest.mock('axios', () => ({ isAxiosError: jest.fn(() => false) }));

// The real module pulls in a transitive chain that breaks under ts-jest (an
// ESM-only nestjs-zod import); mock it like roadmap.service.spec.ts does.
jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: jest.fn().mockImplementation(() => ({ create: jest.fn() })),
}));
jest.mock('../analytics/service/analytics.service', () => ({
  AnalyticsService: jest.fn(),
}));

import { AiAppsService } from './ai-apps.service';

const MEMBER = {
  uid: 'member-1',
  name: 'Ada Lovelace',
  image: { url: 'https://cdn.example.com/ada.png' },
  location: { city: 'London', country: 'United Kingdom', continent: 'Europe' },
  skills: [{ title: 'Engineering' }, { title: 'Research' }],
  teamMemberRoles: [
    {
      role: 'Engineer',
      mainTeam: true,
      teamLead: false,
      team: { uid: 'team-1', name: 'Protocol Labs' },
    },
    {
      role: null,
      mainTeam: false,
      teamLead: true,
      team: { uid: 'team-2', name: 'Side Project' },
    },
  ],
};

const ACCESS = {
  memberUid: 'member-1',
  policies: [
    {
      uid: 'assignment-1',
      code: 'directory_admin_pl_internal',
      name: 'Directory Admin',
      role: 'Directory Admin',
      group: 'PL Internal',
      permissions: ['ai_apps.write'],
      permissionItems: [{ uid: 'perm-1', code: 'ai_apps.write', description: 'Deploy apps', module: 'AI Apps' }],
    },
    { uid: 'assignment-2', code: 'founder_plc_other', name: 'Founder', role: 'Founder', group: 'PLC Other' },
  ],
  directPermissions: ['plaa.view'],
  effectivePermissions: ['ai_apps.read', 'ai_apps.write', 'plaa.view'],
};

const ROLES = [
  {
    uid: 'policy_directory_admin_pl_internal',
    code: 'directory_admin_pl_internal',
    name: 'Directory Admin',
    description: 'Admins',
  },
  { uid: 'policy_founder_plc_other', code: 'founder_plc_other', name: 'Founder', description: null },
];

const PERMISSION_ITEMS = [
  { uid: 'ai_apps.read', code: 'ai_apps.read', description: null },
  { uid: 'perm_ai_apps_write', code: 'ai_apps.write', description: 'Deploy apps' },
  { uid: null, code: 'plaa.view', description: null },
];

function buildService(overrides: Record<string, any> = {}) {
  const prisma = {
    member: { findUnique: jest.fn().mockResolvedValue(MEMBER) },
    policy: {
      findMany: jest.fn().mockResolvedValue([
        { uid: 'policy_directory_admin_pl_internal', code: 'directory_admin_pl_internal', description: 'Admins' },
        { uid: 'policy_founder_plc_other', code: 'founder_plc_other', description: null },
      ]),
    },
    permission: {
      // No row for `plaa.view`: an implied permission still gets an item.
      findMany: jest.fn().mockResolvedValue([
        { uid: 'perm_ai_apps_write', code: 'ai_apps.write', description: 'Deploy apps' },
        { uid: 'ai_apps.read', code: 'ai_apps.read', description: null },
      ]),
    },
    ...overrides,
  };
  const accessControl = { getMemberAccess: jest.fn().mockResolvedValue(ACCESS) };
  return {
    service: new AiAppsService(
      prisma as any,
      {} as any,
      { create: jest.fn() } as any,
      { trackEvent: jest.fn() } as any,
      undefined,
      accessControl as any
    ),
    prisma,
    accessControl,
  };
}

describe('AiAppsService getMemberContext', () => {
  it('throws 404 when the member does not exist', async () => {
    const { service, prisma } = buildService();
    prisma.member.findUnique.mockResolvedValue(null);
    await expect(service.getMemberContext('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns the curated public identity under `member`', async () => {
    const { service } = buildService();
    const result = await service.getMemberContext('member-1');
    expect(result).toEqual({
      member: {
        uid: 'member-1',
        name: 'Ada Lovelace',
        image: 'https://cdn.example.com/ada.png',
        location: { city: 'London', country: 'United Kingdom', continent: 'Europe' },
        skills: ['Engineering', 'Research'],
        teams: [
          { uid: 'team-1', name: 'Protocol Labs', role: 'Engineer', mainTeam: true, teamLead: false },
          { uid: 'team-2', name: 'Side Project', role: null, mainTeam: false, teamLead: true },
        ],
        roles: ROLES,
        permissions: ['ai_apps.read', 'ai_apps.write', 'plaa.view'],
        permissionItems: PERMISSION_ITEMS,
      },
    });
  });

  it.each([
    ['has passed', new Date('2026-01-01'), false],
    ['is later', new Date('2099-01-01'), true],
    ['is not set', null, true],
  ])('a lead whose end date %s: teamLead', async (_when, endDate, teamLead) => {
    const { service, prisma } = buildService();
    const teamMemberRoles = MEMBER.teamMemberRoles.map((role) => ({ ...role, endDate }));
    prisma.member.findUnique.mockResolvedValue({ ...MEMBER, teamMemberRoles });
    const { member } = await service.getMemberContext('member-1');
    expect(member.teams).toEqual([
      { uid: 'team-1', name: 'Protocol Labs', role: 'Engineer', mainTeam: true, teamLead: false },
      { uid: 'team-2', name: 'Side Project', role: null, mainTeam: false, teamLead },
    ]);
    const { select } = prisma.member.findUnique.mock.calls[0][0];
    expect(select.teamMemberRoles.select).toMatchObject({ teamLead: true, endDate: true });
  });

  it('gives empty role and permission lists to a member who has none', async () => {
    const { service, accessControl } = buildService();
    accessControl.getMemberAccess.mockResolvedValue({ ...ACCESS, policies: [], effectivePermissions: [] });
    const { member } = await service.getMemberContext('member-1');
    expect(member.roles).toEqual([]);
    expect(member.permissions).toEqual([]);
    expect(member.permissionItems).toEqual([]);
  });

  it('reads the access on every call, so a role change shows on the next open', async () => {
    const { service, accessControl } = buildService();
    await service.getMemberContext('member-1');
    accessControl.getMemberAccess.mockResolvedValue({
      ...ACCESS,
      policies: [ACCESS.policies[1]],
      effectivePermissions: ['plaa.view'],
    });
    const { member } = await service.getMemberContext('member-1');
    expect(accessControl.getMemberAccess).toHaveBeenCalledTimes(2);
    expect(accessControl.getMemberAccess).toHaveBeenLastCalledWith('member-1');
    expect(member.roles).toEqual([ROLES[1]]);
    expect(member.permissions).toEqual(['plaa.view']);
    expect(member.permissionItems).toEqual([PERMISSION_ITEMS[2]]);
  });

  it('fails when the access lookup fails instead of answering with empty lists', async () => {
    const { service, accessControl } = buildService();
    accessControl.getMemberAccess.mockRejectedValue(new Error('db down'));
    await expect(service.getMemberContext('member-1')).rejects.toThrow('db down');
  });

  it('shares the policy uid, not the assignment uid, and no group or permission module', async () => {
    const { service } = buildService();
    const { member } = await service.getMemberContext('member-1');
    for (const role of member.roles) {
      expect(Object.keys(role).sort()).toEqual(['code', 'description', 'name', 'uid']);
      expect(role.uid).not.toMatch(/^assignment-/);
    }
    for (const item of member.permissionItems) {
      expect(Object.keys(item).sort()).toEqual(['code', 'description', 'uid']);
    }
    expect(member.permissionItems.map((item) => item.code)).toEqual(member.permissions);
  });

  it('tolerates a member without image, location, skills, or teams', async () => {
    const { service, prisma } = buildService();
    prisma.member.findUnique.mockResolvedValue({
      uid: 'member-2',
      name: 'No Frills',
      image: null,
      location: null,
      skills: [],
      teamMemberRoles: [],
    });
    const result = await service.getMemberContext('member-2');
    expect(result.member).toEqual({
      uid: 'member-2',
      name: 'No Frills',
      image: null,
      location: null,
      skills: [],
      teams: [],
      roles: ROLES,
      permissions: ['ai_apps.read', 'ai_apps.write', 'plaa.view'],
      permissionItems: PERMISSION_ITEMS,
    });
  });

  it('selects only curated public fields (no raw relations leak through)', async () => {
    const { service, prisma } = buildService();
    await service.getMemberContext('member-1');
    const select = prisma.member.findUnique.mock.calls[0][0].select;
    expect(Object.keys(select).sort()).toEqual(
      ['image', 'location', 'name', 'skills', 'teamMemberRoles', 'uid'].sort()
    );
    const result = await service.getMemberContext('member-1');
    expect(result.member).not.toHaveProperty('teamMemberRoles');
  });

  it('never exposes contact info (email, office-hours link)', async () => {
    const { service, prisma } = buildService();
    const result = await service.getMemberContext('member-1');
    const select = prisma.member.findUnique.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('email');
    expect(select).not.toHaveProperty('officeHours');
    expect(result.member).not.toHaveProperty('email');
    expect(result.member).not.toHaveProperty('officeHours');
  });
});

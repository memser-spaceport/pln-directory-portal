// The real services and guards pull in ES-module-only dependencies that this Jest setup cannot load.
jest.mock('../members/members.service', () => ({ MembersService: class {} }));
jest.mock('../members/investor-profile.service', () => ({ InvestorProfileService: class {} }));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class {} }));
jest.mock('../guards/auth.guard', () => ({ AuthGuard: class {}, InternalAuthGuard: class {} }));
jest.mock('../guards/user-access-token-validate.guard', () => ({ UserAccessTokenValidateGuard: class {} }));
jest.mock('../guards/user-token-check.guard', () => ({
  OptionalUserTokenCheckGuard: class {},
  UserTokenCheckGuard: class {},
  StrictOptionalUserTokenCheckGuard: class {},
}));
jest.mock('../guards/service-auth.guard', () => ({ ServiceAuthGuard: class {} }));
jest.mock('../guards/admin-auth.guard', () => ({
  AdminAuthGuard: class {},
  TeamMembershipSourceReadAuthGuard: class {},
}));
jest.mock('../interceptors/verified-member.interceptor', () => ({ IsVerifiedMemberInterceptor: class {} }));
jest.mock('../teams/teams.service', () => ({ TeamsService: class {} }));
jest.mock('../follows/follows.service', () => ({ FollowsService: class {} }));
jest.mock('../team-enrichment/team-enrichment.service', () => ({ TeamEnrichmentService: class {} }));
jest.mock('../deals/deals.service', () => ({ DealsService: class {} }));
jest.mock('../member-cv-imports/member-cv-imports.service', () => ({ MemberCvImportsService: class {} }));
jest.mock('../member-experiences/member-experiences.service', () => ({ MemberExperiencesService: class {} }));
jest.mock('../pl-events/pl-events.service', () => ({ PLEventsService: class {} }));
jest.mock('../pl-events/pl-event-guests.service', () => ({ PLEventGuestsService: class {} }));
jest.mock('../pl-events/pl-event-sync.service', () => ({ PLEventSyncService: class {} }));
jest.mock('../pl-events/pl-event-locations.service', () => ({ PLEventLocationsService: class {} }));
jest.mock('../rbac/rbac.guard', () => ({ RbacGuard: class {} }));

import { ForbiddenException } from '@nestjs/common';
// Order matters: the contracts schemas import each other in a cycle that resolves only from the members side.
import { MemberController } from '../members/members.controller';
import { TeamsController } from '../teams/teams.controller';
import { PLEventsController } from '../pl-events/pl-events.controller';
import { MemberExperiencesController } from '../member-experiences/member-experiences.controller';
import { MemberCvImportsController } from '../member-cv-imports/member-cv-imports.controller';
import { DealsController } from '../deals/deals.controller';

/**
 * LAB-3506: the edit routes a member uses stamp `profileUpdatedAt` after a successful write. The member stamp is
 * passed the editor's email; `ProfileActivityService.memberEdited` writes only when it is the member's own
 * (last-seen.interceptor.spec.ts checks that SQL), so an admin editing another member stamps nothing. The team stamp
 * is passed the editor's email too; `teamEdited` writes only when the editor is a member of the team.
 */
const activity = () => ({
  memberEdited: jest.fn().mockResolvedValue(undefined),
  teamEdited: jest.fn().mockResolvedValue(undefined),
});

const MEMBER_ROUTES = [
  'PUT v1/member/:uid',
  'PATCH v1/members/:uid',
  'PATCH members/:uid/self-role',
  'DELETE members/:uid/image',
  'PUT members/:uid/investor-profile',
] as const;
type MemberRoute = typeof MEMBER_ROUTES[number];

describe('member edit routes stamp MemberActivity.profileUpdatedAt', () => {
  const SELF = { uid: 'm1', email: 'ada@example.com', isDirectoryAdmin: false };
  const OTHER = { uid: 'm2', email: 'bob@example.com', isDirectoryAdmin: false };
  const ADMIN = { uid: 'admin-1', email: 'admin@example.com', isDirectoryAdmin: true };

  function setup(requestor: typeof SELF) {
    const membersService = {
      findMemberByEmail: jest.fn().mockResolvedValue(requestor),
      checkIfAdminUser: jest.fn().mockReturnValue(requestor.isDirectoryAdmin),
      updateMemberByUid: jest.fn().mockResolvedValue({ uid: 'm1' }),
      updateMemberFromParticipantsRequest: jest.fn().mockResolvedValue({ uid: 'm1' }),
      setMemberRole: jest.fn().mockResolvedValue({ uid: 'm1' }),
      deleteMemberImage: jest.fn().mockResolvedValue({ uid: 'm1' }),
    };
    const investorProfiles = { createOrUpdateInvestorProfile: jest.fn().mockResolvedValue({ uid: 'ip-1' }) };
    const stamps = activity();
    const logger = { info: jest.fn(), error: jest.fn() };
    const controller = new MemberController(
      membersService as never,
      investorProfiles as never,
      logger as never,
      {} as never,
      stamps as never
    );
    const req = { userEmail: requestor.email };
    const routes: Record<MemberRoute, () => Promise<unknown>> = {
      'PUT v1/member/:uid': () =>
        controller.updateMember(
          'm1',
          { participantType: 'MEMBER', referenceUid: 'm1', newData: { email: 'ada@example.com' } },
          req
        ),
      'PATCH v1/members/:uid': () => controller.updateMemberByUid('m1', { bio: 'New bio' }, req),
      'PATCH members/:uid/self-role': () => controller.updateOwnRole('m1', { role: 'Engineer' }, req),
      'DELETE members/:uid/image': () => controller.deleteMemberImage('m1', req),
      'PUT members/:uid/investor-profile': () =>
        controller.createOrUpdateInvestorProfile('m1', { investorProfile: {} }, req),
    };
    return { routes, stamps };
  }

  it.each(MEMBER_ROUTES)('%s: the member’s own edit stamps their profile', async (route) => {
    const { routes, stamps } = setup(SELF);
    await routes[route]();
    expect(stamps.memberEdited).toHaveBeenCalledWith('m1', 'ada@example.com');
    expect(stamps.teamEdited).not.toHaveBeenCalled();
  });

  it.each(MEMBER_ROUTES)('%s: an admin’s edit passes the admin’s email, which the stamp ignores', async (route) => {
    const { routes, stamps } = setup(ADMIN);
    await routes[route]();
    expect(stamps.memberEdited).toHaveBeenCalledWith('m1', 'admin@example.com');
  });

  it.each(MEMBER_ROUTES)('%s: a refused edit stamps nothing', async (route) => {
    const { routes, stamps } = setup(OTHER);
    await expect(routes[route]()).rejects.toBeInstanceOf(ForbiddenException);
    expect(stamps.memberEdited).not.toHaveBeenCalled();
  });

  it('a failed write stamps nothing', async () => {
    const { stamps } = setup(SELF);
    const membersService = {
      findMemberByEmail: jest.fn().mockResolvedValue(SELF),
      updateMemberByUid: jest.fn().mockRejectedValue(new Error('db down')),
    };
    const controller = new MemberController(
      membersService as never,
      {} as never,
      { info: jest.fn() } as never,
      {} as never,
      stamps as never
    );
    await expect(controller.updateMemberByUid('m1', { bio: 'x' }, { userEmail: SELF.email })).rejects.toThrow(
      'db down'
    );
    expect(stamps.memberEdited).not.toHaveBeenCalled();
  });
});

describe('member experience and CV import routes stamp MemberActivity.profileUpdatedAt', () => {
  it('create, update and delete an experience stamp the experience’s member', async () => {
    const service = {
      assertSelfOrAdmin: jest.fn().mockResolvedValue(undefined),
      create: jest.fn().mockResolvedValue({ uid: 'e1' }),
      findOne: jest.fn().mockResolvedValue({ uid: 'e1', memberUid: 'm1' }),
      update: jest.fn().mockResolvedValue({ uid: 'e1' }),
      remove: jest.fn().mockResolvedValue({ uid: 'e1' }),
    };
    const stamps = activity();
    const controller = new MemberExperiencesController(service as never, stamps as never);
    const req = { userEmail: 'ada@example.com' };
    await controller.create({ memberUid: 'm1', title: 't', company: 'c', isCurrent: true } as never, req);
    await controller.update({ params: { uid: 'e1' }, body: { title: 'x' } } as never, req);
    await controller.remove({ params: { uid: 'e1' } } as never, req);
    expect(stamps.memberEdited.mock.calls).toEqual([
      ['m1', 'ada@example.com'],
      ['m1', 'ada@example.com'],
      ['m1', 'ada@example.com'],
    ]);
  });

  it('a refused experience edit stamps nothing', async () => {
    const service = {
      assertSelfOrAdmin: jest.fn().mockRejectedValue(new ForbiddenException()),
      findOne: jest.fn().mockResolvedValue({ uid: 'e1', memberUid: 'm1' }),
    };
    const stamps = activity();
    const controller = new MemberExperiencesController(service as never, stamps as never);
    await expect(
      controller.remove({ params: { uid: 'e1' } } as never, { userEmail: 'bob@example.com' })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(stamps.memberEdited).not.toHaveBeenCalled();
  });

  it('applying a CV import stamps the member', async () => {
    const service = { apply: jest.fn().mockResolvedValue({ applied: true }) };
    const stamps = activity();
    const controller = new MemberCvImportsController(service as never, stamps as never);
    await controller.apply({ params: { uid: 'm1' }, body: {} } as never, { userEmail: 'ada@example.com' });
    expect(stamps.memberEdited).toHaveBeenCalledWith('m1', 'ada@example.com');
  });
});

describe('team edit routes stamp TeamActivity.profileUpdatedAt', () => {
  function teams() {
    const teamsService = {
      validateRequestor: jest.fn().mockResolvedValue(undefined),
      updateTeamFromParticipantsRequest: jest.fn().mockResolvedValue({ uid: 't1' }),
      isTeamMemberOrAdmin: jest.fn().mockResolvedValue(undefined),
      addEditTeamAsk: jest.fn().mockResolvedValue({ uid: 't1' }),
      updateTeamMemberRoleAndInvestorProfile: jest.fn().mockResolvedValue({ uid: 't1' }),
    };
    const stamps = activity();
    const controller = new TeamsController(
      teamsService as never,
      {} as never,
      {} as never,
      {} as never,
      stamps as never
    );
    return { controller, stamps, teamsService };
  }
  const req = { userEmail: 'ada@example.com' };

  it('PUT v1/teams/:uid', async () => {
    const { controller, stamps } = teams();
    await controller.updateOne('t1', {}, req);
    expect(stamps.teamEdited).toHaveBeenCalledWith('t1', 'ada@example.com');
  });

  it('the team asks route', async () => {
    const { controller, stamps } = teams();
    await controller.addAsk('t1', { teamName: 'T', ask: {} }, req);
    expect(stamps.teamEdited).toHaveBeenCalledWith('t1', 'ada@example.com');
  });

  it('PATCH v1/teams/:uid/profile-update', async () => {
    const { controller, stamps } = teams();
    await controller.memberSelfUpdate('t1', {}, req as never);
    expect(stamps.teamEdited).toHaveBeenCalledWith('t1', 'ada@example.com');
  });

  it('a refused team edit stamps nothing', async () => {
    const { controller, stamps, teamsService } = teams();
    teamsService.validateRequestor.mockRejectedValue(new ForbiddenException());
    await expect(controller.updateOne('t1', {}, req)).rejects.toBeInstanceOf(ForbiddenException);
    expect(stamps.teamEdited).not.toHaveBeenCalled();
  });

  it('a deal submission stamps the submitter’s team as the service resolved it, and nothing without one', async () => {
    const dealsService = {
      submitDeal: jest
        .fn()
        .mockResolvedValueOnce({ uid: 'd1', authorTeam: { uid: 't1', name: 'T' } })
        .mockResolvedValueOnce({ uid: 'd2', authorTeam: null }),
    };
    const stamps = activity();
    const controller = new DealsController(dealsService as never, stamps as never);
    await controller.submitDeal({ userEmail: 'ada@example.com' } as never, {} as never);
    expect(stamps.teamEdited).toHaveBeenLastCalledWith('t1', 'ada@example.com');
    await controller.submitDeal({} as never, {} as never);
    expect(stamps.teamEdited).toHaveBeenLastCalledWith(undefined, undefined);
  });

  describe('IRL guest routes', () => {
    const MEMBER = { uid: 'm1', email: 'ada@example.com' };
    function irl() {
      const memberService = {
        findMemberByEmail: jest.fn().mockResolvedValue(MEMBER),
        isMemberPartOfTeams: jest.fn().mockResolvedValue(true),
        checkIfAdminUser: jest.fn().mockReturnValue(false),
      };
      const guestService = {
        createPLEventGuestByLocation: jest.fn().mockResolvedValue({}),
        updateMyPlansAtLocation: jest.fn().mockResolvedValue({}),
        checkIfEventsAreUpcoming: jest.fn().mockReturnValue(true),
      };
      const locations = { getPLEventLocationByUid: jest.fn().mockResolvedValue({ upcomingEvents: [] }) };
      const stamps = activity();
      const controller = new PLEventsController(
        memberService as never,
        {} as never,
        locations as never,
        guestService as never,
        {} as never,
        {} as never,
        stamps as never
      );
      return { controller, stamps };
    }
    const request = { userEmail: 'ada@example.com', query: {} };

    it('an add that carries a team stamps it', async () => {
      const { controller, stamps } = irl();
      await controller.createPLEventGuestByLocation('loc-1', { teamUid: 't1', events: [] } as never, request);
      expect(stamps.teamEdited).toHaveBeenCalledWith('t1', 'ada@example.com');
    });

    it('an edit of my plans that carries a team stamps it; one without a team stamps nothing', async () => {
      const { controller, stamps } = irl();
      await controller.updateMyGuestPlansByLocation('loc-1', { teamUid: 't1', events: [] }, request);
      expect(stamps.teamEdited).toHaveBeenLastCalledWith('t1', 'ada@example.com');
      await controller.updateMyGuestPlansByLocation('loc-1', { events: [] }, request);
      expect(stamps.teamEdited).toHaveBeenLastCalledWith(undefined, 'ada@example.com');
    });
  });
});

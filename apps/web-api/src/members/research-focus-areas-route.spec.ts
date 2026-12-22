import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, INTERCEPTORS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { MemberController } from './members.controller';

// The real services and guards pull in ES-module-only dependencies that this Jest setup cannot load.
jest.mock('./members.service', () => ({ MembersService: class {} }));
jest.mock('./investor-profile.service', () => ({ InvestorProfileService: class {} }));
jest.mock('../guards/user-token-validation.guard', () => ({ UserTokenValidation: class {} }));
jest.mock('../guards/auth.guard', () => ({ AuthGuard: class {} }));
jest.mock('../guards/user-access-token-validate.guard', () => ({ UserAccessTokenValidateGuard: class {} }));
jest.mock('../guards/user-token-check.guard', () => ({ OptionalUserTokenCheckGuard: class {} }));
jest.mock('../guards/service-auth.guard', () => ({ ServiceAuthGuard: class {} }));
jest.mock('../interceptors/verified-member.interceptor', () => ({ IsVerifiedMemberInterceptor: class {} }));

// LAB-3630: the research focus area options are read with the same viewer handling as the list they filter.
describe('GET /v1/members-search/research-focus-areas', () => {
  const handler = MemberController.prototype.searchMembersResearchFocusAreas;
  const list = MemberController.prototype.searchMembers;

  it('is a GET on its own static path', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('/v1/members-search/research-focus-areas');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
  });

  it('has the guards, interceptors and no-cache rule of GET /v1/members-search', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual(Reflect.getMetadata(GUARDS_METADATA, list));
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toHaveLength(1);
    expect(Reflect.getMetadata(INTERCEPTORS_METADATA, handler)).toEqual(
      Reflect.getMetadata(INTERCEPTORS_METADATA, list)
    );
    expect(Reflect.getMetadata('ignoreCaching', handler)).toBe(true);
  });

  it('passes the raw query to the service', async () => {
    const membersService = { searchMembersResearchFocusAreas: jest.fn().mockResolvedValue({ items: [] }) };
    const controller = new MemberController(
      membersService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any
    );
    const query = { collection: 'researchers', search: 'ada', researchFocusAreas: ['Public Goods'] };
    expect(await controller.searchMembersResearchFocusAreas({ query } as any)).toEqual({ items: [] });
    expect(membersService.searchMembersResearchFocusAreas).toHaveBeenCalledWith(query);
  });
});

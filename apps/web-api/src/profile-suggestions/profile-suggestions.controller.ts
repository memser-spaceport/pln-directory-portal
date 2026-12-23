import { Controller } from '@nestjs/common';
import { Api, ApiDecorator, initNestServer } from '@ts-rest/nest';
import type { ProfileSuggestionsResponse } from 'libs/contracts/src/schema/profile-suggestions';
import { apiMembers } from '../../../../libs/contracts/src/lib/contract-member';
import { apiTeam } from '../../../../libs/contracts/src/lib/contract-team';
import { NoCache } from '../decorators/no-cache.decorator';
import { ProfileSuggestionsService } from './profile-suggestions.service';

const memberServer = initNestServer(apiMembers);
const teamServer = initNestServer(apiTeam);
type MemberRoutes = typeof memberServer.routeShapes;
type TeamRoutes = typeof teamServer.routeShapes;

/**
 * Public, with no auth guard: the answer is the same for every visitor (LAB-3730).
 *
 * `@NoCache()` is required. `MyCacheInterceptor` would keep the whole response for a day, so a profile hidden a minute
 * ago would stay linked. The service caches the ranking only, and reads the profiles live.
 */
@Controller()
@NoCache()
export class ProfileSuggestionsController {
  constructor(private readonly suggestions: ProfileSuggestionsService) {}

  @Api(memberServer.route.getMemberSuggestions)
  async getMemberSuggestions(
    @ApiDecorator() { params: { uid } }: MemberRoutes['getMemberSuggestions']
  ): Promise<ProfileSuggestionsResponse> {
    return { items: await this.suggestions.forMember(uid) };
  }

  @Api(teamServer.route.getTeamSuggestions)
  async getTeamSuggestions(
    @ApiDecorator() { params: { uid } }: TeamRoutes['getTeamSuggestions']
  ): Promise<ProfileSuggestionsResponse> {
    return { items: await this.suggestions.forTeam(uid) };
  }
}

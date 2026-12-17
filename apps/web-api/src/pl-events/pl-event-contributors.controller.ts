import { Controller } from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { apiEvents } from 'libs/contracts/src/lib/contract-pl-events';
import { NoCache } from '../decorators/no-cache.decorator';
import { PLEventContributorsService } from './pl-event-contributors.service';

const server = initNestServer(apiEvents);

/**
 * The Event contributors page (LAB-3645). Public: no guard, and a signed-in viewer gets the same response. Not cached,
 * like the other public event reads, so a new mark or an approved event shows at once.
 */
@Controller()
export class PLEventContributorsController {
  constructor(private readonly contributorsService: PLEventContributorsService) {}

  @Api(server.route.getPLEventContributorsList)
  @NoCache()
  async getContributors() {
    return await this.contributorsService.list();
  }
}

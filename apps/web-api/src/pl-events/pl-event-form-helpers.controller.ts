import { BadRequestException, Body, Controller, HttpCode, NotFoundException, Query, UseGuards } from '@nestjs/common';
import { Api, initNestServer } from '@ts-rest/nest';
import { apiEvents } from 'libs/contracts/src/lib/contract-pl-events';
import {
  eventIssuesMessage,
  PLEventAgendaParseBody,
  PLEventAgendaParseBodySchema,
} from 'libs/contracts/src/schema/pl-event-body';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { LocationTransferService } from '../utils/location-transfer/location-transfer.service';
import { PLEventFormHelpersService } from './pl-event-form-helpers.service';
import {
  HOST_QUERY_MAX_LENGTH,
  HOST_QUERY_MIN_LENGTH,
  hostQueryLength,
  PLEventHostSuggestionsService,
} from './pl-event-host-suggestions.service';
import { isLocalEventSubmitEnabled } from './pl-event-submit.constants';

const server = initNestServer(apiEvents);

function one(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Lookups the event submit form uses while it is filled in (LAB-3343): venue suggestions, a place's address and
 * time zone, and agenda text to sessions. Each keeps a key on the server. LAB-3655 adds host suggestions: directory
 * members and teams for the host and co-host fields. The form is for signed-in members, so every route needs a user
 * token (401 without one) and uses the normal member rate limit.
 *
 * Listed before `PLEventsController` in the module, so `/v1/irl/events/places` and `/v1/irl/events/hosts` are matched
 * before `/:uid`.
 * Every route answers 404 while `EVENTS_LOCAL_SUBMIT_ENABLED` is off.
 */
@Controller()
@UseGuards(UserTokenValidation)
export class PLEventFormHelpersController {
  constructor(
    private readonly locationTransferService: LocationTransferService,
    private readonly formHelpersService: PLEventFormHelpersService,
    private readonly hostSuggestionsService: PLEventHostSuggestionsService
  ) {}

  @Api(server.route.searchPLEventPlaces)
  @NoCache()
  async searchPlaces(@Query() query: Record<string, unknown>) {
    this.assertEnabled();
    const text = one(query?.query);
    if (!text) {
      throw new BadRequestException('query is required');
    }
    return await this.locationTransferService.searchVenues(text);
  }

  @Api(server.route.resolvePLEventPlace)
  @NoCache()
  async resolvePlace(@Query() query: Record<string, unknown>) {
    this.assertEnabled();
    const placeId = one(query?.placeId);
    const address = one(query?.address);
    if (!placeId && !address) {
      throw new BadRequestException('placeId or address is required');
    }
    return await this.locationTransferService.resolvePlace({ placeId, address });
  }

  /**
   * LAB-3655: up to 8 members and teams whose name contains `query`. Blank or missing: 400. Under 2 characters after
   * trimming: no suggestions and no database query. Over 100: 400.
   */
  @Api(server.route.searchPLEventHosts)
  @NoCache()
  async searchHosts(@Query() query: Record<string, unknown>) {
    this.assertEnabled();
    const text = one(query?.query);
    if (!text) {
      throw new BadRequestException('query is required');
    }
    const length = hostQueryLength(text);
    if (length > HOST_QUERY_MAX_LENGTH) {
      throw new BadRequestException(`query must be at most ${HOST_QUERY_MAX_LENGTH} characters`);
    }
    if (length < HOST_QUERY_MIN_LENGTH) {
      return { items: [] };
    }
    return await this.hostSuggestionsService.suggest(text);
  }

  @Api(server.route.parsePLEventAgenda)
  @HttpCode(200)
  @NoCache()
  async parseAgenda(@Body() rawBody: unknown) {
    this.assertEnabled();
    const parsed = PLEventAgendaParseBodySchema.safeParse(rawBody ?? {});
    if (!parsed.success) {
      throw new BadRequestException(eventIssuesMessage(parsed.error.issues));
    }
    return await this.formHelpersService.parseAgenda(parsed.data as PLEventAgendaParseBody);
  }

  private assertEnabled(): void {
    if (!isLocalEventSubmitEnabled()) {
      throw new NotFoundException();
    }
  }
}

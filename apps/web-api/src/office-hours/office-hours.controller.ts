import {
  Body,
  Controller,
  NotFoundException,
  Req,
  UseGuards,
  UsePipes,
  Param,
  ForbiddenException,
} from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { NoCache } from '../decorators/no-cache.decorator';
import { apiMemberInteractions } from '../../../../libs/contracts/src/lib/contract-member-interaction';
import { MembersService } from '../members/members.service';
import { ZodValidationPipe } from 'nestjs-zod';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import {
  MemberFollowUpQueryParams,
  ResponseMemberFollowUpWithRelationsSchema,
  MemberFollowUpStatus,
  MemberFollowUpType,
  CreateMemberInteractionSchemaDto,
  CreateMemberFeedbackSchemaDto,
} from 'libs/contracts/src/schema';
import { ApiQueryFromZod } from '../decorators/api-query-from-zod';
import { ApiOkResponseFromZod } from '../decorators/api-response-from-zod';
import { OfficeHoursService } from './office-hours.service';
import {
  CheckLinkBodySchema,
  FeedbackBodySchema,
  InteractionBodySchema,
  parseOfficeHoursBody,
} from './office-hours-save-fields';
import { MemberFollowUpsService } from '../member-follow-ups/member-follow-ups.service';

const server = initNestServer(apiMemberInteractions);

@Controller()
@NoCache()
export class OfficeHoursController {
  constructor(
    private readonly memberService: MembersService,
    private readonly interactionService: OfficeHoursService,
    private readonly followUpService: MemberFollowUpsService
  ) {}

  @Api(server.route.createMemberInteraction)
  @ApiBody({ type: CreateMemberInteractionSchemaDto })
  @UseGuards(UserTokenValidation)
  async createMemberInteraction(@Body() rawBody: unknown, @Req() request: Request): Promise<any> {
    const body = parseOfficeHoursBody(InteractionBodySchema, rawBody);
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const interval = parseInt(process.env.INTERACTION_INTERVAL_DELAY_IN_MILLISECONDS || '1800000');
    const result: any = await this.interactionService.findInteractions({
      where: {
        sourceMemberUid: member?.uid,
        targetMemberUid: body.targetMemberUid,
        createdAt: {
          gte: new Date(new Date().getTime() - interval),
        },
      },
      include: {
        interactionFollowUps: {
          where: {
            type: MemberFollowUpType.Enum.MEETING_INITIATED,
            status: {
              in: [MemberFollowUpStatus.Enum.PENDING, MemberFollowUpStatus.Enum.CLOSED],
            },
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    if (member.uid === body.targetMemberUid) {
      throw new ForbiddenException('Interaction with yourself is forbidden');
    }
    // One scheduleMeetingCount bump per source/target pair per interval: replay returns the existing interaction.
    if (body.type === 'SCHEDULE_MEETING' && body.targetMemberUid) {
      const recentScheduleMeeting = result?.find((interaction: any) => interaction?.type === 'SCHEDULE_MEETING');
      if (recentScheduleMeeting) {
        return recentScheduleMeeting;
      }
    }
    return await this.interactionService.createInteraction(body, member);
  }

  @Api(server.route.getMemberInteractionFollowUps)
  @ApiQueryFromZod(MemberFollowUpQueryParams)
  @ApiOkResponseFromZod(ResponseMemberFollowUpWithRelationsSchema.array())
  @UseGuards(UserTokenValidation)
  @NoCache()
  async findAll(@Req() request: Request) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseMemberFollowUpWithRelationsSchema);
    const { status }: any = request.query;
    delete request.query.status;
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(request.query);
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    builtQuery.where = {
      AND: [
        builtQuery.where,
        {
          createdBy: member?.uid,
          status: status ? { in: status.split(',') } : {},
        },
        this.followUpService.buildDelayedFollowUpQuery(),
      ],
    };
    return this.followUpService.getFollowUps(builtQuery);
  }

  @Api(server.route.createMemberInteractionFeedback)
  @ApiBody({ type: CreateMemberFeedbackSchemaDto })
  @UseGuards(UserTokenValidation)
  async createMemberInteractionFeedback(
    @Param('uid') interactionFollowUpUid: string,
    @Body() rawBody: unknown,
    @Req() request: Request
  ): Promise<any> {
    const body = parseOfficeHoursBody(FeedbackBodySchema, rawBody);
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const followUps = await this.followUpService.getFollowUps({
      where: {
        uid: interactionFollowUpUid,
        createdBy: member?.uid,
        status: {
          in: [MemberFollowUpStatus.Enum.PENDING, MemberFollowUpStatus.Enum.CLOSED],
        },
      },
    });
    if (followUps && followUps.length === 0) {
      throw new NotFoundException(`There is no follow-up associated with the given ID: ${interactionFollowUpUid}`);
    }
    return await this.interactionService.createInteractionFeedback(body, member, followUps?.[0]);
  }

  @Api(server.route.closeMemberInteractionFollowUp)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation)
  async closeMemberInteractionFollowUp(
    @Param('interactionUid') interactionUid: string,
    @Param('followUpUid') followUpUid: string,
    @Req() request: Request
  ): Promise<any> {
    const member: any = await this.memberService.findMemberByEmail(request['userEmail']);
    const followUps = await this.followUpService.getFollowUps({
      where: {
        uid: followUpUid,
        interactionUid,
        createdBy: member?.uid,
        status: MemberFollowUpStatus.Enum.PENDING,
      },
    });
    if (followUps && followUps.length === 0) {
      throw new NotFoundException(`No pending follow-up found for the given ID: ${followUpUid}.
       It may have been closed or does not exist.`);
    }
    return await this.interactionService.closeMemberInteractionFollowUpByID(followUpUid);
  }

  // New endpoints
  @Api(server.route.checkAllOfficeHoursLinks)
  @UseGuards(UserTokenValidation)
  async checkAllOfficeHoursLinks(@Req() request: Request) {
    const requester: any = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!requester || !this.memberService.checkIfAdminUser(requester)) {
      throw new ForbiddenException(`Member isn't authorized to trigger a batch office hours link check`);
    }
    return await this.interactionService.checkAllLinksBatch();
  }

  @Api(server.route.checkOfficeHoursLink)
  @UseGuards(UserTokenValidation)
  async checkOfficeHoursLink(@Body() body: unknown) {
    const { link } = parseOfficeHoursBody(CheckLinkBodySchema, body);
    return await this.interactionService.checkProvidedLink(link || '');
  }

  @Api(server.route.reportBrokenOfficeHoursAttempt)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation)
  async reportBrokenOfficeHoursAttempt(@Param('uid') uid: string, @Req() request: Request) {
    const requester: any = await this.memberService.findMemberByEmail(request['userEmail']);
    return await this.interactionService.reportBrokenOHAttempt(uid, requester);
  }

  @Api(server.route.checkMemberOfficeHoursLink)
  @UseGuards(UserTokenValidation)
  async checkMemberOfficeHoursLink(@Param('uid') uid: string, @Req() request: Request) {
    const requester: any = await this.memberService.findMemberByEmail(request['userEmail']);
    if (!requester) {
      throw new NotFoundException(`Requester not found for ${request['userEmail']}`);
    }
    if (uid !== requester.uid && !this.memberService.checkIfAdminUser(requester)) {
      throw new ForbiddenException(`Member isn't authorized to check another member's office hours link`);
    }
    return await this.interactionService.checkAndUpdateMemberLink(uid);
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PushNotificationCategory } from '@prisma/client';
import { CreateTimeRequestDto } from 'libs/contracts/src/schema';
import { OFFICE_HOURS_PERMISSIONS } from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { PrismaService } from '../shared/prisma.service';
import { defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { AwsService } from '../utils/aws/aws.service';
import { renderTimeRequestEmail } from './time-request-email';
import { TimeRequestDelivery, TimeRequester, TimeRequestTarget } from './time-requests.types';

@Injectable()
export class TimeRequestsService {
  private readonly logger = new Logger(TimeRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accessControlV2Service: AccessControlV2Service,
    private readonly awsService: AwsService,
    private readonly pushNotificationsService: PushNotificationsService
  ) {}

  async create(email: string | undefined, input: CreateTimeRequestDto): Promise<{ uid: string }> {
    if (!email?.trim()) {
      throw new UnauthorizedException('Invalid Session. Please login and try again');
    }

    const requester = await this.loadRequester(email.toLowerCase().trim());
    if (requester.uid === input.targetMemberUid) {
      throw new BadRequestException('You cannot request time with yourself');
    }
    await this.requireDemandWrite(requester.uid);
    const target = await this.loadTarget(input.targetMemberUid);
    if (target.officeHours?.trim()) {
      throw new ConflictException('This member has office hours; book a meeting instead');
    }

    const row = await this.prisma.timeRequest.create({
      data: { requesterUid: requester.uid, targetMemberUid: target.uid, message: input.message },
      select: { uid: true },
    });
    const delivery = { uid: row.uid, requester, target, message: input.message };
    await this.emailTarget(delivery);
    await this.notifyTarget(delivery);
    return { uid: row.uid };
  }

  private async loadRequester(email: string): Promise<TimeRequester> {
    const now = new Date();
    const requester = await this.prisma.member.findFirst({
      where: { email, deletedAt: null },
      select: {
        uid: true,
        name: true,
        role: true,
        teamMemberRoles: {
          where: { OR: [{ endDate: null }, { endDate: { gte: now } }] },
          select: { mainTeam: true, team: { select: { name: true } } },
        },
      },
    });
    if (!requester) {
      throw new ForbiddenException('Member not found');
    }
    return { ...requester, email };
  }

  private async requireDemandWrite(memberUid: string): Promise<void> {
    const { allowed } = await this.accessControlV2Service.hasPermission(
      memberUid,
      OFFICE_HOURS_PERMISSIONS.DEMAND_WRITE
    );
    if (!allowed) {
      throw new ForbiddenException('You do not have permission to request time');
    }
  }

  private async loadTarget(uid: string): Promise<TimeRequestTarget> {
    const target = await this.prisma.member.findFirst({
      where: { uid, deletedAt: null },
      select: { uid: true, name: true, email: true, officeHours: true, accessLevel: true },
    });
    if (!target || ['L0', 'Rejected'].includes(target.accessLevel ?? '')) {
      throw new NotFoundException('Member not found');
    }
    return target;
  }

  /** A failed email does not fail the request, as with the intro request's Telegram post. */
  private async emailTarget(delivery: TimeRequestDelivery): Promise<void> {
    const { uid, requester, target, message } = delivery;
    if (!target.email) {
      this.logger.warn(`Time request ${uid}: target ${target.uid} has no email`);
      return;
    }
    try {
      const email = renderTimeRequestEmail({
        requesterUid: requester.uid,
        requesterName: requester.name,
        requesterEmail: requester.email,
        requesterRole: requester.role,
        requesterTeam: this.mainTeamName(requester),
        targetUid: target.uid,
        targetName: target.name,
        message,
      });
      await this.awsService.sendHtmlEmail({
        from: defaultMemberServicesFrom(),
        to: [target.email],
        replyTo: requester.email,
        ...email,
      });
    } catch (error) {
      this.logger.error(`Time request ${uid} email failed: ${this.errorText(error)}`);
    }
  }

  private async notifyTarget(delivery: TimeRequestDelivery): Promise<void> {
    const { uid, requester, target, message } = delivery;
    try {
      await this.pushNotificationsService.create({
        category: PushNotificationCategory.OFFICE_HOURS_REQUEST,
        title: `${requester.name} would like time with you`,
        description: message,
        link: `/members/${requester.uid}`,
        recipientUid: target.uid,
        isPublic: false,
      });
    } catch (error) {
      this.logger.error(`Time request ${uid} notification failed: ${this.errorText(error)}`);
    }
  }

  private mainTeamName(requester: TimeRequester): string | null {
    const roles = requester.teamMemberRoles;
    return (roles.find((role) => role.mainTeam) ?? roles[0])?.team.name ?? null;
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}

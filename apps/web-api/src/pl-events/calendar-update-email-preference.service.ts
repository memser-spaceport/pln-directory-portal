import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';

/**
 * The calendar update email preference (LAB-3751) on the `NotificationSetting` row, as `ActivationEmailPreferenceService`
 * does it for activation emails: no row means on, reads never create a row, writes upsert one and touch no other column.
 * Prisma-only, so the settings routes and the public stop link use it without importing the events module.
 */
@Injectable()
export class CalendarUpdateEmailPreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(memberUid: string): Promise<boolean> {
    const setting = await this.prisma.notificationSetting.findUnique({
      where: { memberUid },
      select: { calendarUpdateEmailsEnabled: true },
    });
    return setting?.calendarUpdateEmailsEnabled ?? true;
  }

  /** The preference as the signed-in GET route returns it; 404 for an unknown member. Never creates a row. */
  async get(memberUid: string): Promise<{ memberUid: string; calendarUpdateEmailsEnabled: boolean }> {
    await this.findMember(memberUid);
    return { memberUid, calendarUpdateEmailsEnabled: await this.isEnabled(memberUid) };
  }

  /** Sets it from the stop link, List-Unsubscribe, "Turn them back on" or email settings; 404 for an unknown member. */
  async change(
    memberUid: string,
    enabled: boolean
  ): Promise<{ email: string | null; calendarUpdateEmailsEnabled: boolean }> {
    const member = await this.findMember(memberUid);
    const setting = await this.prisma.notificationSetting.upsert({
      where: { memberUid },
      update: { calendarUpdateEmailsEnabled: enabled },
      create: { memberUid, calendarUpdateEmailsEnabled: enabled },
      select: { calendarUpdateEmailsEnabled: true },
    });
    return { email: member.email, calendarUpdateEmailsEnabled: setting.calendarUpdateEmailsEnabled };
  }

  private async findMember(memberUid: string): Promise<{ uid: string; email: string | null }> {
    const member = await this.prisma.member.findUnique({
      where: { uid: memberUid },
      select: { uid: true, email: true },
    });
    if (!member) {
      throw new NotFoundException(`Member with uid '${memberUid}' not found`);
    }
    return member;
  }
}

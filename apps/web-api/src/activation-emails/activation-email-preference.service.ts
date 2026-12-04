import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';

/**
 * The activation-emails preference (LAB-3506), stored on the local `NotificationSetting` row. A member without a
 * row has it on. Reads never create a row; writes upsert one and touch no other column, so stopping activation
 * emails changes no other email setting.
 *
 * Prisma-only on purpose, like `SuggestedCandidatesEmailPreferenceService`: the settings routes and the send use it
 * without importing `NotificationSettingsModule` and its dependencies.
 */
@Injectable()
export class ActivationEmailPreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(memberUid: string): Promise<boolean> {
    const setting = await this.prisma.notificationSetting.findUnique({
      where: { memberUid },
      select: { activationEmailsEnabled: true },
    });
    return setting?.activationEmailsEnabled ?? true;
  }

  /** The preference as the signed-in GET route returns it; 404 for an unknown member. Never creates a row. */
  async get(memberUid: string): Promise<{ memberUid: string; activationEmailsEnabled: boolean }> {
    await this.findMember(memberUid);
    return { memberUid, activationEmailsEnabled: await this.isEnabled(memberUid) };
  }

  /**
   * Sets the preference from the stop link, List-Unsubscribe, "Turn them back on" or email settings; 404 for an
   * unknown member. `changed` is false when it already had that value (absent row counts as on), so a
   * repeated call succeeds and is not tracked twice.
   */
  async change(
    memberUid: string,
    enabled: boolean
  ): Promise<{ email: string | null; activationEmailsEnabled: boolean; changed: boolean }> {
    const member = await this.findMember(memberUid);
    const wasEnabled = await this.isEnabled(memberUid);
    const activationEmailsEnabled = await this.write(memberUid, enabled);
    return { email: member.email, activationEmailsEnabled, changed: wasEnabled !== enabled };
  }

  private async write(memberUid: string, enabled: boolean): Promise<boolean> {
    const setting = await this.prisma.notificationSetting.upsert({
      where: { memberUid },
      update: { activationEmailsEnabled: enabled },
      create: { memberUid, activationEmailsEnabled: enabled },
      select: { activationEmailsEnabled: true },
    });
    return setting.activationEmailsEnabled;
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

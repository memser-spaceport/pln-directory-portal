import { Injectable, NotFoundException } from '@nestjs/common';
import { MembersService } from '../members/members.service';
import { PrismaService } from '../shared/prisma.service';
import { MemberSignUpNotificationsService } from '../member-sign-up-notifications/member-sign-up-notifications.service';
import { PartnerSignUpInput, SIGN_UP_PARTNERS } from './partner-sign-up.constants';

/**
 * Sign-up for a reader who came from a partner app (Neuro Atlas) to sign in with LabOS and has no account yet
 * (LAB-3563). The member is created like any other sign-up: pending, with no directory access. The partner's policy
 * goes with it, so the app sees the reader's permissions in the sign-in redeem response straight away.
 */
@Injectable()
export class PartnerSignUpService {
  constructor(
    private readonly membersService: MembersService,
    private readonly prisma: PrismaService,
    private readonly memberSignUpNotifications: MemberSignUpNotificationsService
  ) {}

  async signUp(input: PartnerSignUpInput): Promise<{ uid: string }> {
    const { policyCode } = SIGN_UP_PARTNERS[input.partner];

    const member = await this.membersService.createMemberAndAttach(
      { name: input.name, email: input.email, isUserConsent: input.agreed, signUpSource: input.partner },
      { requestorEmail: input.email }
    );

    await this.assignPolicy(member.uid, policyCode);
    void this.memberSignUpNotifications.notifySignUp(member.uid);
    return { uid: member.uid };
  }

  private async assignPolicy(memberUid: string, policyCode: string) {
    const policy = await this.prisma.policy.findUnique({ where: { code: policyCode }, select: { uid: true } });
    if (!policy) {
      throw new NotFoundException(`Policy not found: ${policyCode}`);
    }

    await this.prisma.policyAssignment.upsert({
      where: { memberUid_policyUid: { memberUid, policyUid: policy.uid } },
      update: {},
      create: { memberUid, policyUid: policy.uid },
    });
  }
}

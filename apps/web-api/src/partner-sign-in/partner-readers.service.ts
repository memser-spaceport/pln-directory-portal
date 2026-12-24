import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import { PartnerSignUpService } from '../partner-sign-up/partner-sign-up.service';
import { SignUpPartner } from '../partner-sign-up/partner-sign-up.constants';
import { likeLiteral } from '../pl-events/pl-event-host-match';

/**
 * The member behind an email that a partner app's reader has just proved (an email code, or a verified Google or
 * GitHub address). Readers are LabOS members like any other: an address that has an account signs in as that member,
 * whatever way they usually sign in to LabOS.
 */
@Injectable()
export class PartnerReadersService {
  constructor(private readonly prisma: PrismaService, private readonly partnerSignUp: PartnerSignUpService) {}

  async findMember(email: string): Promise<string | null> {
    const member = await this.prisma.member.findFirst({
      where: { email: { equals: likeLiteral(email.trim()), mode: 'insensitive' }, deletedAt: null },
      select: { uid: true },
    });
    return member?.uid ?? null;
  }

  /**
   * The reader's member, created as a partner sign-up (pending, with the partner's policy) when the address has no
   * account yet. The partner app shows its reader the Terms and the Privacy Policy before the reader signs in.
   */
  async findOrCreateMember(input: { partner: SignUpPartner; email: string; name: string }): Promise<string> {
    const existing = await this.findMember(input.email);
    if (existing) return existing;
    try {
      const { uid } = await this.partnerSignUp.signUp({
        partner: input.partner,
        email: input.email.trim().toLowerCase(),
        name: input.name.trim().slice(0, 100) || input.email.split('@')[0],
        agreed: true,
      });
      return uid;
    } catch (error) {
      // Two sign-ins of the same new reader at once: the other one created the member.
      if (error instanceof ConflictException) {
        const created = await this.findMember(input.email);
        if (created) return created;
      }
      throw error;
    }
  }
}

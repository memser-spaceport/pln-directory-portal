import { BadRequestException, CACHE_MANAGER, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Cache } from 'cache-manager';
import { randomBytes } from 'crypto';
import { MemberSignInService, SignedInMember } from '../integration-keys/member-sign-in.service';
import { SignUpPartner } from '../partner-sign-up/partner-sign-up.constants';
import { EmailCodesClient } from './email-codes.client';
import { PartnerReadersService } from './partner-readers.service';
import {
  cacheKey,
  CompleteSignUpInput,
  EMAIL_CODE_LIMIT,
  EMAIL_VERIFY_ATTEMPTS,
  SIGN_UP_TICKET_TTL_SECONDS,
  VerifyEmailCodeInput,
} from './partner-sign-in.constants';

export type EmailSignInResult =
  | { status: 'signed_in'; member: SignedInMember }
  | { status: 'sign_up_required'; signUpToken: string; email: string };

/**
 * Email-code sign-in for a partner app's own form (LAB-3563): the reader types an email and a code into the partner's
 * page, never a LabOS one. The partner's server calls these with its integration key. Whether an address has an
 * account is only told once the reader has proved the address with the code.
 */
@Injectable()
export class EmailSignInService {
  constructor(
    private readonly codes: EmailCodesClient,
    private readonly readers: PartnerReadersService,
    private readonly signIn: MemberSignInService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache
  ) {}

  async sendCode(email: string): Promise<{ token: string }> {
    await this.countOrRefuse(cacheKey('email-sends', email), EMAIL_CODE_LIMIT.max, EMAIL_CODE_LIMIT.windowSeconds);
    return { token: await this.codes.send(email) };
  }

  async verifyCode(input: VerifyEmailCodeInput): Promise<EmailSignInResult> {
    await this.countOrRefuse(
      cacheKey('email-verifies', input.token),
      EMAIL_VERIFY_ATTEMPTS,
      SIGN_UP_TICKET_TTL_SECONDS
    );
    const email = await this.codes.verify(input.token, input.code);

    const memberUid = input.signUp
      ? await this.readers.findOrCreateMember({ partner: input.partner, email, name: input.signUp.name })
      : await this.readers.findMember(email);
    if (memberUid) return { status: 'signed_in', member: await this.signIn.member(memberUid) };

    const signUpToken = randomBytes(32).toString('base64url');
    await this.cache.set(
      cacheKey('sign-up', signUpToken),
      { email, partner: input.partner },
      { ttl: SIGN_UP_TICKET_TTL_SECONDS }
    );
    return { status: 'sign_up_required', signUpToken, email };
  }

  /** The reader proved an email with no account, then gave a name and accepted the Terms. */
  async completeSignUp(input: CompleteSignUpInput): Promise<{ status: 'signed_in'; member: SignedInMember }> {
    const key = cacheKey('sign-up', input.signUpToken);
    const ticket = await this.cache.get<{ email: string; partner: SignUpPartner }>(key);
    if (!ticket) throw new BadRequestException({ error: 'sign_up_expired' });
    await this.cache.del(key);
    const memberUid = await this.readers.findOrCreateMember({ ...ticket, name: input.name });
    return { status: 'signed_in', member: await this.signIn.member(memberUid) };
  }

  /** A fixed window counter in the shared cache; refuses once `max` is passed. */
  private async countOrRefuse(key: string, max: number, windowSeconds: number) {
    const entry = await this.cache.get<{ count: number; until: number }>(key);
    const now = Date.now();
    const current = entry && entry.until > now ? entry : { count: 0, until: now + windowSeconds * 1000 };
    if (current.count >= max) {
      throw new HttpException({ error: 'too_many_attempts' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const ttl = Math.max(1, Math.ceil((current.until - now) / 1000));
    await this.cache.set(key, { count: current.count + 1, until: current.until }, { ttl });
  }
}

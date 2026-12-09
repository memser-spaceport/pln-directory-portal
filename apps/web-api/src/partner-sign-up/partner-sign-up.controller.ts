import { Body, Controller, HttpCode, HttpStatus, Post, UnprocessableEntityException } from '@nestjs/common';
import { NoCache } from '../decorators/no-cache.decorator';
import { PartnerSignUpSchema } from './partner-sign-up.constants';
import { PartnerSignUpService } from './partner-sign-up.service';

@Controller('v1/partner-sign-up')
export class PartnerSignUpController {
  constructor(private readonly partnerSignUp: PartnerSignUpService) {}

  /** Called by the LabOS sign-in page. Public, like every other sign-up; the reader proves the email at sign-in. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @NoCache()
  async signUp(@Body() body: unknown) {
    const parsed = PartnerSignUpSchema.safeParse(body);
    if (!parsed.success) {
      throw new UnprocessableEntityException(parsed.error.issues.map((issue) => issue.message).join('; '));
    }
    return this.partnerSignUp.signUp(parsed.data);
  }
}

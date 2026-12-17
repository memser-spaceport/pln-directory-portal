import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { IntegrationKeysModule } from '../integration-keys/integration-keys.module';
import { PartnerSignUpModule } from '../partner-sign-up/partner-sign-up.module';
import { EmailCodesClient } from './email-codes.client';
import { EmailSignInService } from './email-sign-in.service';
import { OAuthSignInService } from './oauth-sign-in.service';
import { PartnerEmailSignInController, PartnerOAuthController } from './partner-sign-in.controller';
import { PartnerReadersService } from './partner-readers.service';

/** Sign-in on a partner app's own page (Neuro Atlas, LAB-3563): email code, Google and GitHub, without Privy. */
@Module({
  imports: [SharedModule, IntegrationKeysModule, PartnerSignUpModule],
  controllers: [PartnerOAuthController, PartnerEmailSignInController],
  providers: [EmailCodesClient, EmailSignInService, OAuthSignInService, PartnerReadersService],
})
export class PartnerSignInModule {}

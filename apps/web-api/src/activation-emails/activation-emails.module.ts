import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { ActivationEmailService } from './activation-email.service';
import { ActivationEmailsCoreModule } from './activation-emails-core.module';
import { ActivationEmailsPublicController } from './activation-emails-public.controller';

/**
 * Activation emails (LAB-3506): `ActivationEmailService.send` for F1, J3 and later emails, and the public stop and
 * resume routes. Nothing calls `send` yet.
 */
@Module({
  imports: [SharedModule, ActivationEmailsCoreModule],
  controllers: [ActivationEmailsPublicController],
  providers: [ActivationEmailService],
  exports: [ActivationEmailService, ActivationEmailsCoreModule],
})
export class ActivationEmailsModule {}

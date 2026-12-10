import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { LabosAgentAccessService } from '../labos-agent/labos-agent-access.service';
import { SharedModule } from '../shared/shared.module';
import { MemberViewersEmailJob } from './member-viewers-email.job';
import { MemberViewersEmailRunner } from './member-viewers-email.runner';
import { MemberViewersServiceController } from './member-viewers-service.controller';
import { MemberViewersController } from './member-viewers.controller';
import { MemberViewersService } from './member-viewers.service';

/**
 * M1 "Who viewed your profile" (LAB-3547): the viewers of a member profile (`MemberProfileViewDay`, LAB-3546), `GET
 * v1/members/:uid/viewers`, and the M1 activation email with its weekly cron and service route. The email's agent link
 * needs the LabOS agent rule (LAB-3565): `LabosAgentAccessService` is provided here with `AccessControlV2Module`, so
 * this module does not load `LabosAgentModule` (AI search, MCP, the `ai` package). F4 (`office-hours-email`) reads the
 * viewers through the exported `MemberViewersService`.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, AccessControlV2Module],
  controllers: [MemberViewersController, MemberViewersServiceController],
  providers: [MemberViewersService, MemberViewersEmailRunner, MemberViewersEmailJob, LabosAgentAccessService],
  exports: [MemberViewersService],
})
export class MemberViewersModule {}

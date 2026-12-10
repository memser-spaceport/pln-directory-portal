import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { MembersModule } from '../members/members.module';
import { SharedModule } from '../shared/shared.module';
import { TeamViewersEmailJob } from './team-viewers-email.job';
import { TeamViewersEmailRunner } from './team-viewers-email.runner';
import { TeamViewersServiceController } from './team-viewers-service.controller';
import { TeamViewersController } from './team-viewers.controller';
import { TeamViewersService } from './team-viewers.service';

/**
 * F1 "Who viewed your team" (LAB-3504): the viewers of a team (`TeamPageViewDay`, LAB-3507), `GET
 * v1/teams/:uid/viewers`, and the F1 activation email with its weekly cron and service route.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, MembersModule],
  controllers: [TeamViewersController, TeamViewersServiceController],
  providers: [TeamViewersService, TeamViewersEmailRunner, TeamViewersEmailJob],
  // F3 (LAB-3599) and F2 (LAB-3598) pick their leads with the F1 rule.
  exports: [TeamViewersEmailRunner],
})
export class TeamViewersModule {}

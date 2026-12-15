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
  // "Update your team" (LAB-3606) uses the F1 lead rule and the F1 viewers.
  exports: [TeamViewersEmailRunner, TeamViewersService],
})
export class TeamViewersModule {}

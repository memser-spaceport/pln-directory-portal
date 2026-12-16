import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { TeamEventsEmailRunner } from './team-events-email.runner';
import { TeamEventsEmailService } from './team-events-email.service';

/** The "Add events you're going to" rule F3 (LAB-3599). No route, no cron and no send (LAB-3605): import it to use it. */
@Module({
  imports: [SharedModule],
  providers: [TeamEventsEmailService, TeamEventsEmailRunner],
  exports: [TeamEventsEmailService, TeamEventsEmailRunner],
})
export class TeamEventsEmailModule {}

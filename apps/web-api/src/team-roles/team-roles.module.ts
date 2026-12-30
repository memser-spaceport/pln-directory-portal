import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { TeamAdminRequestEmailsService } from '../team-admin-requests/team-admin-request-emails.service';
import { TeamRolesService } from './team-roles.service';

/** Needs only the shared services, so any module can import it without a cycle. */
@Module({
  imports: [SharedModule],
  providers: [TeamRolesService, TeamAdminRequestEmailsService],
  exports: [TeamRolesService, TeamAdminRequestEmailsService],
})
export class TeamRolesModule {}

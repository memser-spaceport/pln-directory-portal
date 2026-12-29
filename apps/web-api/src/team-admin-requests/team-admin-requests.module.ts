import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { TeamRolesModule } from '../team-roles/team-roles.module';
import { TeamAdminRequestsController } from './team-admin-requests.controller';
import { TeamAdminRequestsService } from './team-admin-requests.service';

@Module({
  imports: [SharedModule, TeamRolesModule],
  controllers: [TeamAdminRequestsController],
  providers: [TeamAdminRequestsService],
})
export class TeamAdminRequestsModule {}

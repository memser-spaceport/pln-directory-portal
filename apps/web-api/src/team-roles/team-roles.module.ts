import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { TeamRolesService } from './team-roles.service';

/** Needs only Prisma, so any module can import it without a cycle. */
@Module({
  imports: [SharedModule],
  providers: [TeamRolesService],
  exports: [TeamRolesService],
})
export class TeamRolesModule {}

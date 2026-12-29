import { Module, forwardRef } from '@nestjs/common';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { TeamsHooksService } from './teams.hooks.service';
import { TeamPageViewsController } from './team-page-views.controller';
import { TeamPageViewsService } from './team-page-views.service';
import { SharedModule } from '../shared/shared.module';
import { MembersModule } from '../members/members.module';
import { AskModule } from '../asks/asks.module';
import { HuskyModule } from '../husky/husky.module';
import { AdminModule } from '../admin/admin.module';
import { ParticipantsRequestModule } from '../participants-request/participants-request.module';
import { OpenSearchModule } from '../opensearch/opensearch.module';
import { TeamEnrichmentModule } from '../team-enrichment/team-enrichment.module';
import { FollowsModule } from '../follows/follows.module';
import { TeamRolesModule } from '../team-roles/team-roles.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { ActivationEmailsCoreModule } from '../activation-emails/activation-emails-core.module';

@Module({
  imports: [
    ActivationEmailsCoreModule,
    forwardRef(() => ParticipantsRequestModule),
    forwardRef(() => MembersModule),
    forwardRef(() => AdminModule),
    SharedModule,
    forwardRef(() => AskModule),
    HuskyModule,
    OpenSearchModule,
    forwardRef(() => TeamEnrichmentModule),
    FollowsModule,
    TeamRolesModule,
  ],
  controllers: [TeamsController, TeamPageViewsController],
  providers: [TeamsService, TeamsHooksService, TeamPageViewsService, JwtService],
  exports: [TeamsService, TeamsHooksService, TeamPageViewsService],
})
export class TeamsModule {}

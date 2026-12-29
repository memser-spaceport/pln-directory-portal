import { Module, forwardRef } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { LabosAgentAccessModule } from '../labos-agent/labos-agent-access.module';
import { MembersModule } from '../members/members.module';
import { SharedModule } from '../shared/shared.module';
import { CandidatePoolController } from './candidate-pool.controller';
import { CandidatePoolService } from './candidate-pool.service';
import { CandidatesLaunchAudienceService } from './candidates-launch-audience.service';

@Module({
  imports: [SharedModule, AccessControlV2Module, LabosAgentAccessModule, forwardRef(() => MembersModule)],
  controllers: [CandidatePoolController],
  providers: [CandidatePoolService, CandidatesLaunchAudienceService],
  exports: [CandidatePoolService, CandidatesLaunchAudienceService],
})
export class CandidatePoolModule {}

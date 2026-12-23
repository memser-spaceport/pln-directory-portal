import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { LabosAgentAccessService } from './labos-agent-access.service';

/** Who has the agent. Its own module, so that CandidatePoolModule can ask without a cycle with LabosAgentModule (LAB-3783). */
@Module({
  imports: [AccessControlV2Module],
  providers: [LabosAgentAccessService],
  exports: [LabosAgentAccessService],
})
export class LabosAgentAccessModule {}

import { Module, forwardRef } from '@nestjs/common';
import { MembersModule } from '../members/members.module';
import { SharedModule } from '../shared/shared.module';
import { CandidatePoolController } from './candidate-pool.controller';
import { CandidatePoolService } from './candidate-pool.service';

@Module({
  imports: [SharedModule, forwardRef(() => MembersModule)],
  controllers: [CandidatePoolController],
  providers: [CandidatePoolService],
  exports: [CandidatePoolService],
})
export class CandidatePoolModule {}

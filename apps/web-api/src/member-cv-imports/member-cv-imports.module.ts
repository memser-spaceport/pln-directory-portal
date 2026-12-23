import { Module, forwardRef } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { MembersModule } from '../members/members.module';
import { MemberCvImportsController } from './member-cv-imports.controller';
import { MemberCvImportsService } from './member-cv-imports.service';
import { MemberCvReparseController } from './member-cv-reparse.controller';
import { MemberCvReparseService } from './member-cv-reparse.service';
import { ActivationEmailsCoreModule } from '../activation-emails/activation-emails-core.module';
import { CandidatePoolModule } from '../candidate-pool/candidate-pool.module';

@Module({
  imports: [
    SharedModule,
    ActivationEmailsCoreModule,
    forwardRef(() => CandidatePoolModule),
    forwardRef(() => MembersModule),
  ],
  controllers: [MemberCvImportsController, MemberCvReparseController],
  providers: [MemberCvImportsService, MemberCvReparseService],
  exports: [MemberCvImportsService],
})
export class MemberCvImportsModule {}

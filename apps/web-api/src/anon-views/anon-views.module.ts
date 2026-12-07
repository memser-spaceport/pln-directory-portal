import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { AnonViewsCleanupService } from './anon-views-cleanup.service';

@Module({
  imports: [SharedModule],
  providers: [AnonViewsCleanupService],
})
export class AnonViewsModule {}

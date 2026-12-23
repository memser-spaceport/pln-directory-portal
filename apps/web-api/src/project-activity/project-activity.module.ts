import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { ProjectActivityController } from './project-activity.controller';
import { ProjectActivityJob } from './project-activity.job';
import { ProjectActivityService } from './project-activity.service';

@Module({
  imports: [SharedModule],
  controllers: [ProjectActivityController],
  providers: [ProjectActivityService, ProjectActivityJob, JwtService],
})
export class ProjectActivityModule {}

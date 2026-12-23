import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { ProjectActivityService } from './project-activity.service';
import {
  ListProjectActivityQuery,
  ListProjectActivityQueryDto,
  ProjectActivityDecision,
  ProjectActivityDecisionBodyDto,
} from './dto/project-activity.dto';

/** Admin review of which projects are still active (LAB-3709). */
@ApiTags('Admin - Project activity')
@Controller('v1/admin/project-activity')
@UseGuards(AdminAuthGuard)
@NoCache()
export class ProjectActivityController {
  constructor(private readonly activity: ProjectActivityService) {}

  @Get()
  async list(@Query(new ZodValidationPipe()) query: ListProjectActivityQueryDto) {
    return this.activity.list(query as ListProjectActivityQuery);
  }

  /** Starts a check now, regardless of the job flag. 409 while one is in progress. */
  @Post('run')
  @HttpCode(202)
  async run() {
    return this.activity.startRun();
  }

  @Post(':projectUid/decision')
  @HttpCode(200)
  async decide(
    @Param('projectUid') projectUid: string,
    @Body(new ZodValidationPipe()) body: ProjectActivityDecisionBodyDto,
    @Req() req: any
  ) {
    return this.activity.decide(projectUid, body as ProjectActivityDecision, req?.user?.memberUid);
  }
}

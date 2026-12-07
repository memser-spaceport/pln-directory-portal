import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { ZodValidationPipe } from '@abitia/zod-dto';
import { AdminAuthGuard } from '../guards/admin-auth.guard';
import { NoCache } from '../decorators/no-cache.decorator';
import { JobBoardUnreadableService } from './job-board-unreadable.service';
import { ListUnreadableBoardsQuery, ListUnreadableBoardsQueryDto } from './dto/job-board-unreadable.dto';

/** Admin list of portfolio teams whose job board we couldn't read for 4 weeks (LAB-3414). */
@ApiTags('Admin - Job boards')
@Controller('v1/admin/job-boards/unreadable')
@UseGuards(AdminAuthGuard)
@NoCache()
export class JobBoardUnreadableController {
  constructor(private readonly unreadable: JobBoardUnreadableService) {}

  @Get()
  async list(@Query(new ZodValidationPipe()) query: ListUnreadableBoardsQueryDto) {
    return this.unreadable.list(query as ListUnreadableBoardsQuery);
  }
}

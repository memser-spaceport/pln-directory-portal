import { BadRequestException, Body, Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import {
  CANDIDATE_POOL_MESSAGE_MAX,
  CandidatePoolReachOutBodySchema,
} from 'libs/contracts/src/schema/candidate-pool';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { CandidatePoolService } from './candidate-pool.service';

@ApiTags('Candidate pool')
@Controller('v1/candidate-pool')
@UseGuards(UserTokenValidation)
@NoCache()
export class CandidatePoolController {
  constructor(private readonly candidatePoolService: CandidatePoolService) {}

  @Get('access')
  access(@Req() request: Request) {
    return this.candidatePoolService.access(request['userEmail']);
  }

  @Get('announcement')
  announcement(@Req() request: Request) {
    return this.candidatePoolService.announcement(request['userEmail']);
  }

  @Get()
  list(@Req() request: Request) {
    return this.candidatePoolService.list(request['userEmail']);
  }

  @Post(':memberUid/reach-out')
  reachOut(@Param('memberUid') memberUid: string, @Body() body: unknown, @Req() request: Request) {
    const parsed = CandidatePoolReachOutBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(`message must be 1 to ${CANDIDATE_POOL_MESSAGE_MAX} characters`);
    }
    return this.candidatePoolService.reachOut(request['userEmail'], memberUid, parsed.data.message);
  }
}

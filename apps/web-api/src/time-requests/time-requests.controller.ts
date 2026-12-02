import { Body, Controller, Post, Req, UseGuards, UsePipes } from '@nestjs/common';
import { ZodValidationPipe } from 'nestjs-zod';
import { CreateTimeRequestDto, CreateTimeRequestResponseDto } from 'libs/contracts/src/schema';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { TimeRequestsService } from './time-requests.service';

@Controller('v1/time-requests')
export class TimeRequestsController {
  constructor(private readonly timeRequestsService: TimeRequestsService) {}

  @Post()
  @UseGuards(UserTokenValidation)
  @UsePipes(ZodValidationPipe)
  create(
    @Req() request: { userEmail?: string },
    @Body() body: CreateTimeRequestDto
  ): Promise<CreateTimeRequestResponseDto> {
    return this.timeRequestsService.create(request.userEmail, body);
  }
}

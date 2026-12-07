import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { JwtService } from '../utils/jwt/jwt.service';
import { JobBoardUnreadableController } from './job-board-unreadable.controller';
import { JobBoardUnreadableService } from './job-board-unreadable.service';

@Module({
  imports: [SharedModule],
  controllers: [JobBoardUnreadableController],
  providers: [JobBoardUnreadableService, JwtService],
})
export class JobBoardUnreadableModule {}

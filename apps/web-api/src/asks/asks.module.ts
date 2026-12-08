import { Module } from '@nestjs/common';
import { AskService } from './asks.service';
import { AsksController } from './asks.controller';
import { SharedModule } from '../shared/shared.module';

@Module({
  imports: [SharedModule],
  controllers: [AsksController],
  providers: [AskService],
  exports: [AskService],
})
export class AskModule {}

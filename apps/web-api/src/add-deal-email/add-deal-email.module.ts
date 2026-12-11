import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { AddDealEmailRunner } from './add-deal-email.runner';

/** The "Add a deal" rule F2 (LAB-3598). No route, no cron and no send (LAB-3605): import it to use the rule. */
@Module({
  imports: [SharedModule],
  providers: [AddDealEmailRunner],
  exports: [AddDealEmailRunner],
})
export class AddDealEmailModule {}

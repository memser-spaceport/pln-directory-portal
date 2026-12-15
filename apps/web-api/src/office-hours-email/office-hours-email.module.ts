import { Module } from '@nestjs/common';
import { AccessControlV2Module } from '../access-control-v2/access-control-v2.module';
import { MemberViewersModule } from '../member-viewers/member-viewers.module';
import { SharedModule } from '../shared/shared.module';
import { OfficeHoursEmailRunner } from './office-hours-email.runner';

/**
 * The "Set up Office Hours" rule F4 (LAB-3596). No route, no cron and no send (LAB-3605): import it to use the rule. The
 * viewers come from M1's `MemberViewersService`, and the `oh.supply.write` check from `AccessControlV2Service`.
 */
@Module({
  imports: [SharedModule, MemberViewersModule, AccessControlV2Module],
  providers: [OfficeHoursEmailRunner],
  exports: [OfficeHoursEmailRunner],
})
export class OfficeHoursEmailModule {}

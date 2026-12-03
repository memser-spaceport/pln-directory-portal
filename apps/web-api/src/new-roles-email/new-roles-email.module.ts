import { Module } from '@nestjs/common';
import { ActivationEmailsModule } from '../activation-emails/activation-emails.module';
import { JobOpeningsModule } from '../job-openings/job-openings.module';
import { SharedModule } from '../shared/shared.module';
import { NewRolesEmailJob } from './new-roles-email.job';
import { NewRolesEmailRunner } from './new-roles-email.runner';
import { NewRolesServiceController } from './new-roles-service.controller';

/**
 * J3 "New roles for you" (LAB-3505): the Job Aspirant activation email with its weekly cron and service route.
 */
@Module({
  imports: [SharedModule, ActivationEmailsModule, JobOpeningsModule],
  controllers: [NewRolesServiceController],
  providers: [NewRolesEmailRunner, NewRolesEmailJob],
})
export class NewRolesEmailModule {}

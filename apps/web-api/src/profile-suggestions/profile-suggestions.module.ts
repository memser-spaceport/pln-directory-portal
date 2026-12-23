import { Module } from '@nestjs/common';
import { SharedModule } from '../shared/shared.module';
import { ProfileSuggestionsController } from './profile-suggestions.controller';
import { ProfileSuggestionsService } from './profile-suggestions.service';

/** Suggested members on a member profile and suggested teams on a team profile, for every visitor (LAB-3730). */
@Module({
  imports: [SharedModule],
  controllers: [ProfileSuggestionsController],
  providers: [ProfileSuggestionsService],
})
export class ProfileSuggestionsModule {}

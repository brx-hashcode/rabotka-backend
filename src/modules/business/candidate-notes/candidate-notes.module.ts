import { Module } from '@nestjs/common';

import { AuthModule } from '../../auth/auth.module';
import { TeamModule } from '../team/team.module';
import { CandidateNotesController } from './candidate-notes.controller';
import { CandidateNotesService } from './candidate-notes.service';
import { ScorecardController } from './scorecard.controller';
import { ScorecardService } from './scorecard.service';

/** The team's notes, opinions, scorecards and timeline on a candidate. */
@Module({
  // AuthModule for ProfileAuthGuard's JwtService.
  imports: [AuthModule, TeamModule],
  controllers: [CandidateNotesController, ScorecardController],
  providers: [CandidateNotesService, ScorecardService],
})
export class CandidateNotesModule {}

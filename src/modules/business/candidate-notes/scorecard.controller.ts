import {
  Body,
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { BusinessProfileGuard } from '../../auth/guards/business-profile.guard';
import type { ProfileAuthenticatedRequest } from '../../auth/guards/jwt-auth.guard';
import { ProfileAuthGuard } from '../../auth/guards/profile-auth.guard';
import { TeamService } from '../team/team.service';
import type { ApplicationKind } from './candidate-notes.service';
import {
  CRITERION_LABEL_MAX,
  MAX_CRITERIA,
  MAX_RATING,
  MIN_CRITERIA,
  MIN_RATING,
  RATING_COMMENT_MAX,
} from './scorecard';
import { ScorecardService } from './scorecard.service';

class CriterionDto {
  /** Absent for a new criterion. */
  @IsOptional()
  @IsUUID()
  id?: string | null;

  @IsString()
  @MaxLength(CRITERION_LABEL_MAX)
  label!: string;
}

class CriteriaDto {
  @IsArray()
  @ArrayMinSize(MIN_CRITERIA)
  @ArrayMaxSize(MAX_CRITERIA)
  @ValidateNested({ each: true })
  @Type(() => CriterionDto)
  criteria!: CriterionDto[];
}

class RatingDto {
  @IsUUID()
  criterionId!: string;

  /** 1–5, or null to take it back. */
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(MIN_RATING)
  @Max(MAX_RATING)
  rating!: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(RATING_COMMENT_MAX)
  comment?: string | null;
}

class RatingsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CRITERIA)
  @ValidateNested({ each: true })
  @Type(() => RatingDto)
  ratings!: RatingDto[];
}

const KIND = new ParseEnumPipe({
  rabotka: 'rabotka',
  external: 'external',
} as const);

/**
 * « Grille d'entretien »: an offer's criteria (Recruteurs and Administrateurs
 * change them) and each member's 1–5 on a candidate (an Évaluateur rates too,
 * team-access.ts). Others' ratings show once you have rated every criterion.
 */
@ApiTags('Business')
@ApiBearerAuth()
@Controller('business/me')
@UseGuards(ProfileAuthGuard, BusinessProfileGuard)
export class ScorecardController {
  constructor(
    private readonly scorecards: ScorecardService,
    private readonly team: TeamService,
  ) {}

  private actor(req: ProfileAuthenticatedRequest) {
    return this.team.actor(req.user.profileId, req.user.memberId);
  }

  @Get('offers/:offerId/criteria')
  @ApiOperation({
    summary: 'The offer’s scorecard criteria, in order',
    description:
      'Made from its CV grid, or a few defaults, the first time they are asked for.',
  })
  async criteria(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('offerId', ParseUUIDPipe) offerId: string,
  ) {
    return this.scorecards.criteria(await this.actor(req), offerId);
  }

  @Put('offers/:offerId/criteria')
  @ApiOperation({
    summary: '« Modifier les critères »: the list as it should now be',
    description:
      'A kept criterion keeps its id and ratings; one taken off is archived when rated. Returns the new list.',
  })
  async setCriteria(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('offerId', ParseUUIDPipe) offerId: string,
    @Body() dto: CriteriaDto,
  ) {
    return this.scorecards.setCriteria(
      await this.actor(req),
      offerId,
      dto.criteria,
    );
  }

  @Get('applications/:kind/:id/scorecard')
  @ApiOperation({
    summary: 'A candidate’s scorecard as you see it',
    description:
      'Your ratings, how many rated, and the team’s ratings once you have rated every criterion.',
  })
  async scorecard(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('kind', KIND) kind: ApplicationKind,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.scorecards.scorecard(await this.actor(req), kind, id);
  }

  @Put('applications/:kind/:id/scorecard')
  @ApiOperation({
    summary: 'Rate a candidate on the offer’s criteria',
    description:
      'Each criterion given is set to 1–5 (null takes it back). Returns the scorecard as you now see it.',
  })
  async rate(
    @Req() req: ProfileAuthenticatedRequest,
    @Param('kind', KIND) kind: ApplicationKind,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RatingsDto,
  ) {
    return this.scorecards.rate(await this.actor(req), kind, id, dto.ratings);
  }
}

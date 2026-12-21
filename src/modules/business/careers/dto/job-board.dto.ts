import { ApiPropertyOptional } from '@nestjs/swagger';
import { EmploymentType } from '@prisma/client';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { JOB_BOARD_MAX_PAGE } from '../job-board';

/** The public job board's filters and page (`GET public/job-board`). */
export class JobBoardQueryDto {
  @ApiPropertyOptional({ description: 'Words of the title' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ description: "A trade's slug" })
  @IsOptional()
  @Matches(/^[a-z0-9-]{1,60}$/)
  category?: string;

  @ApiPropertyOptional({ enum: EmploymentType })
  @IsOptional()
  @IsEnum(EmploymentType)
  contract?: EmploymentType;

  @ApiPropertyOptional({ description: 'The last offer of the previous page' })
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional({ maximum: JOB_BOARD_MAX_PAGE })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(JOB_BOARD_MAX_PAGE)
  limit?: number;

  /**
   * rabotka-client's cache-buster (`RabotkaBaseController.bustCache`), sent on
   * every GET. Declared only so `forbidNonWhitelisted` does not 400 the board;
   * never read.
   */
  @ApiPropertyOptional({ description: 'Cache-buster, ignored' })
  @IsOptional()
  @IsString()
  _?: string;
}

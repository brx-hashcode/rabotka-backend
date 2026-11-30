import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProfileType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

/**
 * The person's second account on the same number: a worker adds an employer
 * account, or the reverse. Names, number, address and identity documents are
 * the first account's; only what differs is asked.
 */
export class AddAccountDto {
  @ApiProperty({ enum: ProfileType })
  @IsEnum(ProfileType)
  profileType: ProfileType;

  @ApiPropertyOptional({ description: 'What the new account is about' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({
    description:
      'Job category IDs (max 5): what a worker does, what an employer hires for',
  })
  @Transform(({ value }) =>
    Array.isArray(value) ? value : value != null ? [value] : undefined,
  )
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  @ArrayMaxSize(5)
  categoryIds?: string[];

  @ApiPropertyOptional({
    enum: ['SAME', 'NONE'],
    description:
      'The new account’s photo: the current one (default) or none. A different one is uploaded afterwards (POST profile/me/accounts/:id/avatar).',
  })
  @IsOptional()
  @IsIn(['SAME', 'NONE'])
  avatar?: 'SAME' | 'NONE';
}

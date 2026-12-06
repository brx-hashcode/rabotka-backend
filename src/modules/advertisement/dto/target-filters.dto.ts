import {
  IsOptional,
  IsArray,
  IsString,
  IsInt,
  Min,
  Max,
  ValidateNested,
  IsISO31661Alpha2,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class AgeRangeDto {
  @IsInt()
  @Min(16)
  min: number;

  @IsInt()
  @Max(99)
  max: number;
}

export class TargetFiltersDto {
  /**
   * ISO 3166-1 alpha-2 codes the ad is sent in. Empty or absent: every
   * country — the admin's explicit choice, since an ad has no country of its
   * own.
   */
  @IsOptional()
  @IsArray()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v))
      : value,
  )
  @IsISO31661Alpha2({ each: true })
  countryCodes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sectors?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cities?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  minExperienceYears?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  maxExperienceYears?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  languages?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => AgeRangeDto)
  ageRange?: AgeRangeDto;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  contractTypes?: string[];
}

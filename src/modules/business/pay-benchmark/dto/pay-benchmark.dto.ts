import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EmploymentType, PaymentFlow } from '@prisma/client';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

/** The offer being written, as far as its pay compares. */
export class PayBenchmarkQueryDto {
  @ApiProperty({ description: 'The offer’s métier (job category id).' })
  @IsUUID()
  category!: string;

  @ApiProperty({ enum: EmploymentType })
  @IsEnum(EmploymentType)
  employmentType!: EmploymentType;

  @ApiProperty({ enum: PaymentFlow })
  @IsEnum(PaymentFlow)
  paymentFlow!: PaymentFlow;

  @ApiProperty({ description: 'The pay’s currency (ISO 4217).' })
  @IsString()
  @Length(3, 3)
  currency!: string;

  @ApiProperty({ description: 'The job’s country (ISO 3166-1 alpha-2).' })
  @IsString()
  @Length(2, 2)
  country!: string;

  @ApiPropertyOptional({
    description: 'The job’s city; else the country only.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;
}

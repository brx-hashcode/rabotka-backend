import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BusinessBillingPeriod, BusinessCreditKind } from '@prisma/client';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** A plan as the admin edits it. Null quota: unlimited. */
export class CreateBusinessPlanDto {
  @ApiProperty({
    example: 'pro',
    description: 'Stable code (lowercase, digits, dashes)',
  })
  @Transform(trim)
  @Matches(/^[a-z0-9-]{2,40}$/, {
    message: 'Code : lettres minuscules, chiffres et tirets (2 à 40).',
  })
  code: string;

  @ApiProperty({ example: 'Pro' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional()
  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @ApiProperty()
  @IsInt()
  @Min(0)
  monthlyPriceFcfa: number;

  @ApiProperty()
  @IsInt()
  @Min(0)
  annualPriceFcfa: number;

  @ApiPropertyOptional({ nullable: true, description: 'Null: unlimited' })
  @IsOptional()
  @IsInt()
  @Min(0)
  unlocksPerPeriod?: number | null;

  @ApiPropertyOptional({ nullable: true, description: 'Null: unlimited' })
  @IsOptional()
  @IsInt()
  @Min(0)
  activeOffersLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'CVs the AI screening reads per period. Null: unlimited; 0: not included',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cvScreeningsPerPeriod?: number | null;

  @ApiPropertyOptional({
    description:
      'CVs in one screening, 100 at most (the business app sends them in several requests)',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  cvBatchMax?: number;

  @ApiPropertyOptional({ description: 'Largest CV file, in MB' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  cvFileMaxMb?: number;

  @ApiPropertyOptional({
    description: 'Days a screening keeps its files and contact details',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  cvRetentionDays?: number;

  @ApiPropertyOptional({
    description: 'Questions a business may ask about one analysed CV',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(200)
  cvChatQuestions?: number;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Offers the AI writes per period (« Rédiger avec l’IA »). Null: unlimited; 0: not included',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  offerDraftsPerPeriod?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      '« Vérifier l’identité » requests to outside candidates per period. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  identityChecksPerPeriod?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      '« Test pratique » sent to outside candidates per period. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  testsPerPeriod?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Administrateurs a business may add besides its account holder. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  adminsLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Recruteurs a business may invite. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  recruitersLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Évaluateurs a business may invite. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  reviewersLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Mailboxes the team may connect to import CVs from. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  mailboxesLimit?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'WhatsApp Business numbers the team may connect to import the CVs they receive. Null: unlimited; 0: none',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  whatsappNumbersLimit?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  includesPreselection?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  priorityVisibility?: boolean;

  @ApiPropertyOptional({
    description:
      '« Publier sur LinkedIn » from Rabotka (the share link is open to all)',
  })
  @IsOptional()
  @IsBoolean()
  linkedinPosting?: boolean;

  @ApiPropertyOptional({
    description: '« Exports RH »: candidates, staff register',
  })
  @IsOptional()
  @IsBoolean()
  hrExports?: boolean;

  @ApiPropertyOptional({
    description:
      '« Visio dans Rabotka »: link made in Rabotka, guests, transcription',
  })
  @IsOptional()
  @IsBoolean()
  videoInterviews?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  sortOrder?: number;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'A custom plan: the business (id) it is made for, the only one to see it. Null: the public catalog',
  })
  @IsOptional()
  @IsUUID()
  businessId?: string | null;
}

export class UpdateBusinessPlanDto extends PartialType(CreateBusinessPlanDto) {}

/** Buying (business) or granting (admin) a period of a plan. */
export class SubscribeDto {
  @ApiProperty()
  @IsUUID()
  planId: string;

  @ApiProperty({ enum: ['MONTHLY', 'ANNUAL'] })
  @IsEnum(BusinessBillingPeriod)
  @IsIn(['MONTHLY', 'ANNUAL'])
  billingPeriod: BusinessBillingPeriod;
}

/** Buying packs: `count` times the pack of this kind, at its current price. */
export class BuyPackDto {
  @ApiProperty({ enum: BusinessCreditKind })
  @IsEnum(BusinessCreditKind)
  kind: BusinessCreditKind;

  @ApiProperty({ minimum: 1, maximum: 10 })
  @IsInt()
  @Min(1)
  @Max(10)
  count: number;
}

/** An admin assigning a plan: queued by default, or replacing the running one. */
export class AdminGrantDto extends SubscribeDto {
  @ApiPropertyOptional({
    description: 'End the running period today and start this plan now',
  })
  @IsOptional()
  @IsBoolean()
  startNow?: boolean;
}

/** An admin ending a period. The reason is shown to the business. */
export class AdminCancelSubscriptionDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  @MaxLength(300)
  reason?: string;
}

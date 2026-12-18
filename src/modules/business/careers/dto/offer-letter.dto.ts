import { EmploymentType, PaymentFlow } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  OFFER_LETTER_BENEFITS_MAX,
  OFFER_LETTER_CONDITIONS_MAX,
  OFFER_LETTER_MAX_DAYS,
  OFFER_LETTER_MESSAGE_MAX,
  OFFER_LETTER_POSITION_MAX,
  OFFER_LETTER_TERM_MAX,
} from '../offer-letter';

/** « Envoyer une proposition »: what the business offers. */
export class SendOfferLetterDto {
  @IsString()
  @MinLength(2, { message: 'Indiquez le poste.' })
  @MaxLength(OFFER_LETTER_POSITION_MAX)
  position!: string;

  @IsEnum(EmploymentType)
  contractType!: EmploymentType;

  /** yyyy-mm-dd; absent: « à convenir ». */
  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'Date de début invalide.' })
  startDate?: string | null;

  /** In the offer's currency; absent: « à convenir ». */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(9_999_999_999)
  amount?: number | null;

  @IsOptional()
  @IsEnum(PaymentFlow)
  paymentFlow?: PaymentFlow | null;

  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_CONDITIONS_MAX)
  conditions?: string | null;

  /** « Du lundi au vendredi, 8h-17h »; absent: not stated. */
  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_TERM_MAX)
  hours?: string | null;

  /** « 3 mois, renouvelable une fois »; absent: not stated. */
  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_TERM_MAX)
  probation?: string | null;

  /** « 2,5 jours par mois travaillé »; absent: not stated. */
  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_TERM_MAX)
  paidLeave?: string | null;

  /** Transport, insurance…; absent: none stated. */
  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_BENEFITS_MAX)
  benefits?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(OFFER_LETTER_MAX_DAYS)
  expiresInDays?: number;
}

/** « J'accepte » / « Je refuse » on the status page. */
export class AnswerOfferLetterDto {
  @IsBoolean()
  accept!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(OFFER_LETTER_MESSAGE_MAX)
  message?: string | null;
}

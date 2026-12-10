import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsNumber,
  IsInt,
  IsEnum,
  IsOptional,
  IsDateString,
  IsBoolean,
  IsObject,
  Min,
  Max,
  MinLength,
  MaxLength,
  ValidateIf,
  IsArray,
  ArrayMaxSize,
  ValidateNested,
  Matches,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import { EmploymentType, OfferQuestionKind, PaymentFlow } from '@prisma/client';
import { LocationDto } from '../../../common/dto/location.dto';
import {
  AUTO_REFUSE_MAX_DAYS,
  AUTO_REFUSE_MESSAGE_MAX,
  AUTO_REFUSE_MIN_DAYS,
} from '../../business/automations/automations';

/** Mirrored by `ADDRESS_MIN` in the service, which enforces the same bound. */
const ADDRESS_MIN_LENGTH = 10;

/** « Refus automatique » of the candidates who failed an éliminatoire question. */
export class AutoRefuseDto {
  @ApiProperty({ minimum: AUTO_REFUSE_MIN_DAYS, maximum: AUTO_REFUSE_MAX_DAYS })
  @IsInt()
  @Min(AUTO_REFUSE_MIN_DAYS)
  @Max(AUTO_REFUSE_MAX_DAYS)
  days!: number;

  @ApiPropertyOptional({
    description: 'The refusal sent; {prenom}, {poste}, {entreprise} filled in.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(AUTO_REFUSE_MESSAGE_MAX)
  message?: string | null;
}

/** One question the candidates answer when they apply. */
export class OfferQuestionDto {
  @ApiProperty({ enum: OfferQuestionKind })
  @IsEnum(OfferQuestionKind)
  kind!: OfferQuestionKind;

  @ApiProperty({ example: 'Avez-vous le permis B ?' })
  @IsString()
  @MaxLength(140)
  label!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'CHOICE: 2 to 6 answers',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  options?: string[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({
    description:
      '« Éliminatoire »: an answer outside `accepted` flags the application',
  })
  @IsOptional()
  @IsBoolean()
  knockout?: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'YES_NO: ["yes"] or ["no"]; CHOICE: some of `options`',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true })
  accepted?: string[];

  @ApiPropertyOptional({
    description:
      'Points per answer, 0–10 (never shown to candidates). CHOICE {points: number[]} one per option; YES_NO {yes, no}; NUMBER {steps: {min, points}[]}; DATE {steps: {until: "YYYY-MM-DD", points}[]}. Checked in offer-questions.ts.',
  })
  @IsOptional()
  @IsObject()
  scoring?: Record<string, unknown> | null;
}

export class CreateJobOfferDto extends LocationDto {
  @ApiProperty({ example: 'Plombier pour réparation urgente' })
  @IsString()
  @MinLength(5, { message: 'Le titre doit contenir entre 5 et 100 caractères' })
  @MaxLength(100)
  title!: string;

  @ApiProperty({
    example:
      "Réparation fuite d'eau cuisine, remplacement robinet, vérification tuyauterie",
  })
  @IsString()
  @MinLength(20, {
    message: 'La description doit contenir entre 20 et 2500 caractères',
  })
  @MaxLength(2500, {
    message: 'La description doit contenir entre 20 et 2500 caractères',
  })
  description!: string;

  @ApiPropertyOptional({
    enum: EmploymentType,
    default: EmploymentType.MISSION,
    description:
      'What kind of engagement this is. MISSION (the default) is a one-off gig ' +
      'and is the only type that requires a closing date.',
  })
  @IsOptional()
  @IsEnum(EmploymentType)
  employment_type?: EmploymentType;

  @ApiPropertyOptional({
    example: '2026-02-15T09:00:00.000Z',
    description:
      'When the offer CLOSES to applications. Required for a MISSION; an ' +
      'optional application deadline for any other type (for a business, it ' +
      'stops new applications and keeps the candidates). Enforced in the ' +
      'service, which is the only place that knows both fields.',
  })
  @IsOptional()
  @IsDateString()
  scheduled_at?: string | null;

  @ApiPropertyOptional({
    example: 15000,
    description:
      "The pay, in the employer's currency (its organisation's country's: " +
      'USD in the DRC, FCFA in the CFA zone). Its floor depends on that ' +
      "currency: `GET job-offers/amount-rules`; no ceiling but the column's. " +
      'Omitted = not specified.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01, { message: 'Le montant doit être positif' })
  @Max(99_999_999, { message: 'Le montant est trop élevé' })
  amount?: number;

  @ApiPropertyOptional({
    example: 'USD',
    description:
      "The pay's currency: the job country's own (default) or USD — " +
      '`GET job-offers/amount-rules?country=` lists the choices.',
  })
  @IsOptional()
  @Matches(/^[A-Za-z]{3}$/, { message: 'Devise invalide' })
  currency?: string;

  @ApiPropertyOptional({ enum: PaymentFlow })
  @IsOptional()
  @IsEnum(PaymentFlow)
  payment_flow?: PaymentFlow | null;

  @ApiPropertyOptional({
    example: '123 Avenue de la Paix, Poto-Poto, Brazzaville',
    description:
      'Always optional. Much of the informal work here happens at the ' +
      "worker's own place — a tailor, a mechanic, a hairdresser — and the " +
      'client travels to them, so there is no address to give. The city and ' +
      'country carry the geography. When supplied it must be a real address ' +
      `of at least ${ADDRESS_MIN_LENGTH} characters.`,
  })
  @IsOptional()
  @IsString()
  // Skipped for "", which is how a client CLEARS an address it had set.
  // Without this the only way to remove one would be to omit the field, and
  // omitting it means "leave it alone" on the update path.
  @ValidateIf((o: CreateJobOfferDto) => (o.address ?? '').trim().length > 0)
  @MinLength(ADDRESS_MIN_LENGTH)
  address?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'A job done from anywhere. Clears address, country and city.',
  })
  @IsOptional()
  @IsBoolean()
  isRemote?: boolean;

  @ApiPropertyOptional({ example: 'Apporter vos propres outils' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    example: 'cuid-of-job-category',
    description: 'Optional job category',
  })
  @IsOptional()
  @IsString()
  category_id?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      '« Responsable du recrutement » (a business): an active member of its team who gets this offer’s e-mails with the administrators.',
  })
  @IsOptional()
  @IsUUID()
  hiring_manager_member_id?: string;

  @ApiPropertyOptional({
    example: 2,
    nullable: true,
    description:
      'Number of persons needed. Required except on a business offer, where null leaves it open: no limit, the offer stays open until closed.',
  })
  @IsOptional()
  @IsInt()
  @Min(1, { message: 'Au moins 1 personne requise' })
  @Max(100, { message: 'Maximum 100 personnes' })
  quantity?: number | null;

  @ApiPropertyOptional({
    type: [OfferQuestionDto],
    description:
      'Up to 5 questions the candidates answer when they apply. On an edit, the list replaces the current one; omitted leaves it alone.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => OfferQuestionDto)
  questions?: OfferQuestionDto[];

  @ApiPropertyOptional({
    type: AutoRefuseDto,
    nullable: true,
    description:
      '« Refus automatique » (business offers): null switches it off; omitted leaves it alone on an edit.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutoRefuseDto)
  autoRefuse?: AutoRefuseDto | null;
}

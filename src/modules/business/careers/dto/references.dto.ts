import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ReferenceRehire } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  REFERENCE_QUESTION_MAX,
  REFERENCE_QUESTIONS_MAX,
  REFERENCE_TEXT_MAX,
  REFERENCES_MAX,
} from '../references';

export class AskReferencesDto {
  @ApiProperty({ minimum: 1, maximum: REFERENCES_MAX })
  @IsInt()
  @Min(1)
  @Max(REFERENCES_MAX)
  count!: number;

  @ApiPropertyOptional({
    type: [String],
    description:
      'The free questions, as worded by the recruiter (« Retravailleriez-vous avec… ? » is always asked). Omitted: kept as they are, or the defaults on a first ask.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REFERENCE_QUESTIONS_MAX)
  @IsString({ each: true })
  @MaxLength(REFERENCE_QUESTION_MAX, { each: true })
  questions?: string[];
}

export class RefereeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty()
  @IsEmail()
  @MaxLength(200)
  email!: string;

  @ApiProperty({ description: '« Ancien responsable », « Collègue »…' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  relationship!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  company?: string | null;
}

export class AddReferencesDto {
  @ApiProperty({ type: [RefereeDto] })
  @ArrayMinSize(1)
  @ArrayMaxSize(REFERENCES_MAX)
  @ValidateNested({ each: true })
  @Type(() => RefereeDto)
  referees!: RefereeDto[];
}

export class ReferenceAnswerDto {
  @ApiProperty({ enum: ReferenceRehire })
  @IsEnum(ReferenceRehire)
  rehire!: ReferenceRehire;

  @ApiPropertyOptional({
    type: [String],
    description: 'One per free question, in order; empty when left blank.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REFERENCE_QUESTIONS_MAX)
  @IsString({ each: true })
  @MaxLength(REFERENCE_TEXT_MAX, { each: true })
  answers?: string[];
}

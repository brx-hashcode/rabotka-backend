import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  TEST_ANSWER_MAX,
  TEST_LABEL_MAX,
  TEST_QUESTIONS_MAX,
  TEST_TIME_LIMIT_MAX,
  TEST_TIME_LIMIT_MIN,
} from '../practical-test';
import {
  SUGGEST_COUNT_MAX,
  SUGGEST_INSTRUCTIONS_MAX,
} from '../practical-test-suggest';

export class SaveOfferTestDto {
  @ApiProperty({
    description:
      'CHOICE {label, options, correct: number[], points} · YES_NO {label, correct: "yes"|"no", points} · NUMBER {label, min, max, points}; points 1–10.',
    type: 'array',
    items: { type: 'object' },
  })
  // As sent: the implicit conversion would make each one an empty object
  // and fail « must be an object ». cleanTest checks every field.
  @Transform(({ obj }) => (obj as { questions?: unknown }).questions)
  @IsArray()
  @ArrayMaxSize(TEST_QUESTIONS_MAX)
  @IsObject({ each: true })
  questions!: Record<string, unknown>[];

  @ApiPropertyOptional({
    nullable: true,
    minimum: TEST_TIME_LIMIT_MIN,
    maximum: TEST_TIME_LIMIT_MAX,
    description: 'Minutes from « Commencer »; null: no limit.',
  })
  @IsOptional()
  @IsInt()
  @Min(TEST_TIME_LIMIT_MIN)
  @Max(TEST_TIME_LIMIT_MAX)
  timeLimitMinutes?: number | null;
}

/** « Envoyer le test », with the questions as edited in the dialog. */
export class SendTestDto {
  @ApiPropertyOptional({
    description:
      'The test as edited in the dialog, saved as the offer’s test before sending; omitted: the offer’s test as it is.',
    type: 'array',
    items: { type: 'object' },
  })
  @IsOptional()
  // As sent: the implicit conversion would make each one an empty object
  // and fail « must be an object ». cleanTest checks every field.
  @Transform(({ obj }) => (obj as { questions?: unknown }).questions)
  @IsArray()
  @ArrayMaxSize(TEST_QUESTIONS_MAX)
  @IsObject({ each: true })
  questions?: Record<string, unknown>[];

  @ApiPropertyOptional({
    nullable: true,
    minimum: TEST_TIME_LIMIT_MIN,
    maximum: TEST_TIME_LIMIT_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(TEST_TIME_LIMIT_MIN)
  @Max(TEST_TIME_LIMIT_MAX)
  timeLimitMinutes?: number | null;
}

export class SuggestTestDto {
  @ApiPropertyOptional({
    type: [String],
    description: 'The questions already in the editor, not to repeat.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(40)
  @IsString({ each: true })
  @MaxLength(TEST_LABEL_MAX, { each: true })
  avoid?: string[];

  @ApiPropertyOptional({
    description:
      'What the recruiter wants, in their words: subject, level, kinds of questions.',
    maxLength: SUGGEST_INSTRUCTIONS_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SUGGEST_INSTRUCTIONS_MAX)
  instructions?: string;

  @ApiPropertyOptional({
    description: 'How many questions to suggest (the ones being replaced).',
    minimum: 1,
    maximum: SUGGEST_COUNT_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(SUGGEST_COUNT_MAX)
  count?: number;
}

export class TestAnswersDto {
  @ApiProperty({
    type: [String],
    description:
      'One per question, in order: the option index (CHOICE), "yes"/"no", or the number typed; "" when skipped.',
  })
  @IsArray()
  @ArrayMaxSize(TEST_QUESTIONS_MAX)
  @IsString({ each: true })
  @MaxLength(TEST_ANSWER_MAX, { each: true })
  answers!: string[];
}

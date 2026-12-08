import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { AUTOMATION_MESSAGE_MAX } from '../automations';

export class AutomationsDto {
  /** Null or empty switches it off. */
  @IsOptional()
  @IsString()
  @MaxLength(AUTOMATION_MESSAGE_MAX)
  shortlistMessage?: string | null;

  @IsOptional()
  @IsBoolean()
  waitingReminder?: boolean;
}

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID } from 'class-validator';

/** The person's other account to switch to (one worker, one employer). */
export class SwitchProfileDto {
  @ApiProperty({ description: "The other account's profile id" })
  @IsUUID()
  profileId: string;
}

export class MobileSwitchProfileDto extends SwitchProfileDto {
  @ApiPropertyOptional({
    description: 'The current refresh token, revoked by the switch',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

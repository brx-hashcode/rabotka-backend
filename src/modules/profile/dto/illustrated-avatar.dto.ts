import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, Max, Min } from 'class-validator';
import {
  AVATAR_BACKGROUNDS,
  AVATAR_HAIRS,
  AVATAR_SKINS,
  type AvatarHair,
} from '../illustrated-avatar';

/** A choice from GET public/avatars/illustrated/options. */
export class IllustratedAvatarDto {
  @ApiProperty({ enum: AVATAR_HAIRS })
  @IsIn(AVATAR_HAIRS)
  hair!: AvatarHair;

  @ApiProperty({ minimum: 0, maximum: AVATAR_SKINS.length - 1 })
  @IsInt()
  @Min(0)
  @Max(AVATAR_SKINS.length - 1)
  skin!: number;

  @ApiProperty({ minimum: 0, maximum: AVATAR_BACKGROUNDS.length - 1 })
  @IsInt()
  @Min(0)
  @Max(AVATAR_BACKGROUNDS.length - 1)
  background!: number;
}

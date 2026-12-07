import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class ProfileLinkedinUrlDto {
  @ApiProperty({ example: 'https://www.linkedin.com/in/votre-nom' })
  @IsString()
  @MaxLength(300)
  url!: string;
}

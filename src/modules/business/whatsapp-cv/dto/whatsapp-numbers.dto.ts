import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** What the page sends once Embedded Signup is done. */
export class ConnectWhatsappNumberDto {
  @ApiProperty({ description: 'The code Embedded Signup gave the page' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  code: string;

  @ApiProperty({ description: 'The WhatsApp Business Account chosen' })
  @IsString()
  @Matches(/^\d{1,30}$/)
  wabaId: string;

  @ApiProperty({ description: 'The number chosen, as Meta names it' })
  @IsString()
  @Matches(/^\d{1,30}$/)
  phoneNumberId: string;

  @ApiPropertyOptional({
    description:
      'Shared with the team (holder, Administrateurs, Recruteurs); private when left out on a first connection',
  })
  @IsOptional()
  @IsBoolean()
  shared?: boolean;
}

/** Shares a number's CVs with the team, or keeps them to who connected it. */
export class ShareWhatsappNumberDto {
  @ApiProperty()
  @IsBoolean()
  shared: boolean;
}

/** The files list: the page the previous one pointed to. */
export class WhatsappFilesQueryDto {
  @ApiPropertyOptional({ description: 'The `next` of the previous page' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,6}$/)
  page?: string;
}

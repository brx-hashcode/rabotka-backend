import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** A message typed in the admin « as » a number (WhatsApp simulator). */
export class SimulatorMessageDto {
  @ApiProperty({ example: '+242069917686' })
  @IsString()
  @MinLength(6)
  @MaxLength(20)
  phone: string;

  @ApiProperty({ example: 'Changer de compte' })
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  text: string;
}

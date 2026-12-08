import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class OfferApprovalSettingsDto {
  @ApiProperty({
    description:
      '« Les offres des recruteurs doivent être validées »: a Recruteur’s new offer waits for an Administrateur.',
  })
  @IsBoolean()
  offersNeedApproval!: boolean;
}

export class RefuseOfferDto {
  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Why: shown to the Recruteur on the offer and in its e-mail.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class OfferManagerDto {
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description:
      '« Responsable du recrutement »: an active member of the team; null takes it off.',
  })
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  memberId!: string | null;
}

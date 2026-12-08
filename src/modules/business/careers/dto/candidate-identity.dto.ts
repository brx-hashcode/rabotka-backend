import { IsString, MaxLength, MinLength } from 'class-validator';

/** « Recevoir la demande sur WhatsApp » on the candidate's status page. */
export class CandidateIdentityPhoneDto {
  @IsString({ message: 'Indiquez votre numéro WhatsApp.' })
  @MinLength(6, { message: 'Indiquez votre numéro WhatsApp.' })
  @MaxLength(32)
  phone!: string;
}

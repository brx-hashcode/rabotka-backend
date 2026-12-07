import { IsEmail, IsOptional, IsUUID, MaxLength } from 'class-validator';

/** « Recevoir les nouvelles offres » on a careers page. */
export class CareersAlertDto {
  @IsEmail({}, { message: 'Cet e-mail ne semble pas valide.' })
  @MaxLength(254)
  email!: string;

  /** Only offers of this métier; none: every offer. */
  @IsOptional()
  @IsUUID('4', { message: 'Ce métier n’existe pas.' })
  categoryId?: string | null;
}

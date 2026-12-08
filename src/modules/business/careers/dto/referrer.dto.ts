import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** « Ajouter une personne » in « Liens de cooptation », or renaming them. */
export class ReferrerNameDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value,
  )
  @IsString({ message: 'Indiquez son nom.' })
  @MinLength(2, { message: 'Indiquez son nom.' })
  @MaxLength(80, { message: 'Ce nom est trop long (80 caractères au plus).' })
  name!: string;
}

import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** The fields sent with the file (multipart: strings only). */
export class SpreadsheetImportDto {
  @ApiPropertyOptional({
    description:
      'JSON: each field → the column (0-based) it is read from, or null. The suggested match when absent.',
    example: '{"firstName":0,"lastName":1,"email":2,"phone":null}',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  mapping?: string;

  @ApiPropertyOptional({
    description: '"false" leaves the other columns out; kept by default.',
    enum: ['true', 'false'],
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  keepOthers?: string;
}

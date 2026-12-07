import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { MAIL_HOSTS, type MailHost } from '../imap-servers';

/** The mails list: a search, and the page the previous one pointed to. */
export class MailboxMailsQueryDto {
  @ApiPropertyOptional({ description: 'Words searched in the mails' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({ description: 'The `next` of the previous page' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  page?: string;
}

/**
 * A mailbox to connect: its address and (application) password, and the
 * server when it is not found from the address (« Autre serveur »).
 */
export class ConnectMailboxDto {
  @ApiProperty({ example: 'rh@entreprise.cg' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty({ description: 'Never stored in clear, never sent back' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  password: string;

  @ApiPropertyOptional({
    description: 'Who hosts the mail, when the business knows it',
    enum: MAIL_HOSTS,
  })
  @IsOptional()
  @IsIn(MAIL_HOSTS)
  provider?: MailHost;

  @ApiPropertyOptional({ example: 'mail.entreprise.cg' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(253)
  host?: string;

  @ApiPropertyOptional({
    description: '993 (TLS) or 143 (STARTTLS)',
    enum: [993, 143],
  })
  @IsOptional()
  @Type(() => Number)
  @IsIn([993, 143])
  port?: number;

  @ApiPropertyOptional({
    description:
      'Shared with the team (holder, Administrateurs, Recruteurs); private when left out on a first connection',
  })
  @IsOptional()
  @IsBoolean()
  shared?: boolean;
}

/** Shares a mailbox with the team, or keeps it to the person who connected it. */
export class ShareMailboxDto {
  @ApiProperty()
  @IsBoolean()
  shared: boolean;
}

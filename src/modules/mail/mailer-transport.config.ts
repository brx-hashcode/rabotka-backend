import type { ConfigService } from '@nestjs/config';
import type { MailerOptions } from '@nestjs-modules/mailer';
import type { SendMailOptions } from 'nodemailer';

export function getMailerTransportConfig(config: ConfigService): MailerOptions {
  const host = config.get<string>('SMTP_HOST');
  const port = config.get<number>('SMTP_PORT');
  const secure = config.get<string>('SMTP_SECURE') === 'true';
  const user = config.get<string>('SMTP_USER');
  const pass = config.get<string>('SMTP_PASSWORD');
  const fromAddress = config.get<string>('SMTP_FROM_ADDRESS');
  const fromName = config.get<string>('SMTP_FROM_NAME');

  const from = fromName ? `${fromName} <${fromAddress}>` : fromAddress;

  // The message fields every e-mail inherits, typed as nodemailer's own
  // defaults (MailDefaults = SendMailOptions). @nestjs-modules/mailer 2.x
  // types `defaults` in the layout of @types/nodemailer, where transport
  // options carried the message fields; nodemailer 10 ships its own types and
  // keeps them apart, so an untyped `{ from }` literal no longer fits. The
  // mailer hands `defaults` to createTransport() untouched.
  const defaults: SendMailOptions = { from };

  return {
    transport: {
      host,
      port,
      secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    },
    defaults,
  };
}

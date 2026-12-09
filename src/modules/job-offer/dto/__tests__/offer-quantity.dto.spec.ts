import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateJobOfferDto } from '../create-job-offer.dto';
import { UpdateJobOfferDto } from '../update-job-offer.dto';

/** Same options as the global pipe in main.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});

const QUANTITY_ERRORS = [
  'Au moins 1 personne requise',
  'Maximum 100 personnes',
];

/** The quantity errors the pipe raises for `body` (other fields' errors are ignored). */
async function quantityErrors(
  metatype: new () => unknown,
  body: object,
): Promise<string[]> {
  try {
    const dto = (await pipe.transform(body, { type: 'body', metatype })) as {
      quantity?: unknown;
    };
    return dto.quantity === body['quantity' as keyof object] ? [] : ['changed'];
  } catch (e) {
    const messages = (
      (e as BadRequestException).getResponse() as { message: string[] }
    ).message;
    return messages.filter(
      (m) => QUANTITY_ERRORS.includes(m) || m.includes('quantity'),
    );
  }
}

describe.each([
  ['CreateJobOfferDto', CreateJobOfferDto],
  ['UpdateJobOfferDto', UpdateJobOfferDto],
] as const)('%s quantity', (_name, metatype) => {
  // The business form sends null for « Nombre de personnes » left empty. The
  // implicit conversion once turned that null into an object (the field is
  // typed `number | null`, so its reflected type is Object), and every rule failed.
  it('takes null: a business offer with no set number', async () => {
    expect(await quantityErrors(metatype, { quantity: null })).toEqual([]);
  });

  it('takes a number from 1 to 100', async () => {
    expect(await quantityErrors(metatype, { quantity: 3 })).toEqual([]);
  });

  it('refuses 0 and 101', async () => {
    expect(await quantityErrors(metatype, { quantity: 0 })).toContain(
      'Au moins 1 personne requise',
    );
    expect(await quantityErrors(metatype, { quantity: 101 })).toContain(
      'Maximum 100 personnes',
    );
  });
});

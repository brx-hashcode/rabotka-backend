import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countryOfPhone } from '../dial-codes';

describe('countryOfPhone()', () => {
  it.each([
    ['+242061234567', 'CG'],
    ['+243812345678', 'CD'],
    ['+237699123456', 'CM'],
    ['+241062345678', 'GA'],
    ['+2250701234567', 'CI'],
    ['+221771234567', 'SN'],
    ['+27821234567', 'ZA'],
    ['+33612345678', 'FR'],
  ])('reads %s as %s', (phone, country) => {
    expect(countryOfPhone(phone)).toBe(country);
  });

  it('never reads Congo-Brazzaville as the DRC, or the reverse', () => {
    expect(countryOfPhone('+242 06 123 45 67'.replace(/ /g, ''))).toBe('CG');
    expect(countryOfPhone('+243812345678')).not.toBe('CG');
  });

  it('gives no country for a shared or unknown calling code', () => {
    expect(countryOfPhone('+15551234567')).toBeNull(); // +1: US, Canada, …
    expect(countryOfPhone('+79161234567')).toBeNull(); // +7: Russia, Kazakhstan
    expect(countryOfPhone('+999123')).toBeNull();
  });

  it('gives no country for a number without its +', () => {
    expect(countryOfPhone('061234567')).toBeNull();
    expect(countryOfPhone(null)).toBeNull();
    expect(countryOfPhone('')).toBeNull();
  });

  it('only names countries the geo dataset knows (resolveLocation would refuse them)', () => {
    const dataset = JSON.parse(
      readFileSync(join(__dirname, '..', 'data', 'geo-dataset.json'), 'utf8'),
    ) as { countries: { code: string }[] };
    const known = new Set(dataset.countries.map((c) => c.code));
    // Every code a calling code can map to, through a sample number each.
    for (const prefix of [
      '237',
      '236',
      '235',
      '242',
      '243',
      '240',
      '241',
      '239',
      '244',
      '229',
      '226',
      '238',
      '225',
      '220',
      '233',
      '224',
      '245',
      '231',
      '223',
      '222',
      '227',
      '234',
      '221',
      '232',
      '228',
      '257',
      '269',
      '253',
      '291',
      '251',
      '254',
      '261',
      '265',
      '230',
      '258',
      '250',
      '248',
      '252',
      '211',
      '255',
      '256',
      '260',
      '263',
      '267',
      '266',
      '264',
      '268',
      '27',
      '262',
      '213',
      '20',
      '218',
      '212',
      '249',
      '216',
      '33',
      '32',
      '41',
      '49',
      '39',
      '34',
      '351',
      '86',
      '90',
      '971',
    ]) {
      const code = countryOfPhone(`+${prefix}12345678`);
      expect(code && known.has(code)).toBeTruthy();
    }
  });
});
